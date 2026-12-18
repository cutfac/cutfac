import { Option } from "effect";

import type { ClipCommand } from "./clipCommands.ts";
import { layersIn } from "./clipRegions.ts";
import { anchorSelection, resolveAnchor } from "./clipSelection.ts";
import { secondsAt, timeline, type FrameRange } from "./composition.ts";
import type { Revision } from "./compositionRevision.ts";
import type { Item } from "./items.ts";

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
        ? { ...target.region, ...resolved.value.region, at: secondsAt(film.fps, mark) }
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
        ...(region !== undefined &&
          mark !== undefined && {
            layers: layersIn(film, region, mark).map(({ sceneId, layerId }) => ({
              sceneId,
              layerId,
            })),
          }),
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
  return editSelections(item, doc).selections.some(({ feedbackId: id, range, layers }) => {
    if (id !== feedbackId) return false;

    if ("at" in command) return command.at >= range.from && command.at < range.until;

    if (
      "layerId" in command &&
      layers !== undefined &&
      !layers.some((l) => l.layerId === command.layerId && l.sceneId === command.sceneId)
    )
      return false;

    return range.from === command.range.from && range.until === command.range.until;
  });
}
