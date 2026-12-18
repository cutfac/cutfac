import { Option } from "effect";

import type { ClipCommand } from "./clipCommands.ts";
import { anchorSelection, resolveAnchor } from "./clipSelection.ts";
import {
  secondsAt,
  timeline,
  layerBounds,
  placement,
  type FrameRange,
  type Composition,
} from "./composition.ts";
import type { Revision } from "./compositionRevision.ts";
import type { Item } from "./items.ts";
import type { Region } from "./schema.ts";

function layersIn(film: Composition, region: Region, frame: number) {
  const shot = timeline(film).find((s) => s.until > frame);

  if (shot === undefined) return [];
  const index = frame - shot.from;

  return shot.scene.layers.toReversed().flatMap((layer) => {
    const span = placement(layer, shot.scene.frames);

    if (layer.opacity === 0 || index < span.from || index >= span.until) return [];
    const box = layerBounds(layer, span, index, film.width);

    if (
      box.x >= (region.x + region.w) * film.width ||
      box.y >= (region.y + region.h) * film.height ||
      box.x + box.width <= region.x * film.width ||
      box.y + box.height <= region.y * film.height
    )
      return [];

    return [{ scene: shot.scene.id, layer: layer.id }];
  });
}

export function editSelections(item: Item, doc: Revision) {
  const { film } = doc;
  const shots = timeline(film);
  const unavailableSelections: string[] = [];

  const selections = item.doc.feedback.flatMap((request) => {
    if (request.status !== "open") return [];
    const messages = [request, ...(request.followUps ?? [])];
    const target = messages.findLast((m) => m.timecode !== undefined || m.region !== undefined);

    if (target === undefined || (target.media ?? request.media ?? film.output) !== film.output)
      return [];

    const context = target.context;

    const anchor =
      context?.anchor !== undefined
        ? Option.some(context.anchor)
        : context?.revision !== undefined && context.revision !== doc.revision
          ? Option.none()
          : anchorSelection(film, {
              start: target.timecode,
              end: target.end,
              region: target.region,
            });

    const resolved = Option.flatMap(anchor, (a) => resolveAnchor(film, a));

    if (Option.isNone(resolved)) {
      unavailableSelections.push(request.id);

      return [];
    }

    const { range, mark } = resolved.value;

    const region =
      target.region !== undefined && mark !== undefined
        ? { ...target.region, at: secondsAt(film.fps, mark) }
        : undefined;

    return [
      {
        feedbackId: request.id,
        revision: context?.revision,
        range,
        scenes: shots
          .filter((s) => range.from < s.until && range.until > s.from)
          .map((s) => s.scene.id),
        region,
        ...(region !== undefined && mark !== undefined && { layers: layersIn(film, region, mark) }),
      },
    ];
  });

  return { selections, unavailableSelections };
}

export function matchesSelection(
  item: Item,
  doc: Revision,
  feedbackId: string,
  command: ClipCommand | { readonly range: FrameRange },
) {
  return editSelections(item, doc).selections.some(({ feedbackId: id, range }) => {
    if (id !== feedbackId) return false;

    if ("at" in command) return command.at >= range.from && command.at < range.until;

    return range.from === command.range.from && range.until === command.range.until;
  });
}
