import { Option } from "effect";

import type { ClipCommand } from "./clipCommands.ts";
import { layersIn } from "./clipRegions.ts";
import { anchorSelection, resolveAnchor } from "./clipSelection.ts";
import { type Composition, type FrameRange, secondsAt, timeline } from "./composition.ts";
import type { Revision } from "./compositionRevision.ts";
import type { Item } from "./items.ts";
import type { EditContext, Feedback, Region } from "./schema.ts";

export type RequestSelection =
  | { readonly status: "none" }
  | { readonly status: "otherMedia" }
  | { readonly status: "unresolved" }
  | {
      readonly status: "resolved";
      readonly context: EditContext | undefined;
      readonly range: FrameRange;
      readonly mark: number | undefined;
      readonly region: Region | undefined;
    };

export function requestSelection(
  request: Feedback,
  film: Composition,
  revision: string,
): RequestSelection {
  const messages = [request, ...(request.followUps ?? [])];
  const target = messages.findLast((m) => m.timecode !== undefined || m.region !== undefined);

  if (target === undefined) return { status: "none" };

  if ((target.media ?? request.media ?? film.output) !== film.output)
    return { status: "otherMedia" };

  const context = target.context;

  const anchor =
    context?.anchor !== undefined
      ? Option.some(context.anchor)
      : context?.revision !== undefined && context.revision !== revision
        ? Option.none()
        : anchorSelection(film, {
            start: target.timecode,
            end: target.end,
            region: target.region,
          });

  const resolved = Option.flatMap(anchor, (a) => resolveAnchor(film, a));

  if (Option.isNone(resolved)) return { status: "unresolved" };

  const { range, mark } = resolved.value;

  const region =
    target.region !== undefined && mark !== undefined
      ? { ...target.region, ...resolved.value.region, at: secondsAt(film.fps, mark) }
      : undefined;

  return { status: "resolved", context, range, mark, region };
}

export function editSelections(item: Item, doc: Revision) {
  const { film } = doc;
  const shots = timeline(film);
  const unavailableSelections: string[] = [];

  const selections = item.doc.feedback.flatMap((request) => {
    if (request.status !== "open") return [];
    const selection = requestSelection(request, film, doc.revision);

    if (selection.status === "none" || selection.status === "otherMedia") return [];

    if (selection.status === "unresolved") {
      unavailableSelections.push(request.id);

      return [];
    }

    const { context, range, mark, region } = selection;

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
