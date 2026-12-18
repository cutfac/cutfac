import { Option, Schema } from "effect";

import { anchorSelection } from "../../../src/core/clipSelection.ts";
import type { LiveComposition } from "../../../src/core/composition.ts";
import { SelectionAnchor } from "../../../src/core/compositionTime.ts";
import type { Player } from "./player.ts";
import { anchorOf, projectTarget, type Target } from "./target.ts";

export const SavedSelection = Schema.Struct({
  revision: Schema.String,
  output: Schema.String,
  anchor: SelectionAnchor,
});

type SavedSelection = typeof SavedSelection.Type;

export function rememberTarget(
  doc: LiveComposition | null | undefined,
  media: string | undefined,
  target: Target,
) {
  if (!doc || (media && media !== doc.film.output)) return Option.none<SavedSelection>();

  return Option.map(anchorSelection(doc.film, target), (anchor) => ({
    revision: doc.revision,
    output: doc.film.output,
    anchor,
  }));
}

export function followTarget(
  player: Player,
  target: Target,
  saved: SavedSelection,
  doc: LiveComposition,
): Target {
  if (saved.revision === doc.revision) return target;

  if (saved.output !== doc.film.output) return { lost: true };
  const next = projectTarget(target, doc.film, saved.anchor);

  if (next.lost) return next;
  const from = anchorOf(target);
  const to = anchorOf(next);

  if (from !== undefined && to !== undefined && from !== to) {
    const time = player.position;

    if (
      Math.abs(time - from) < 0.0001 ||
      (target.start !== undefined &&
        target.end !== undefined &&
        time >= target.start &&
        time < target.end)
    ) {
      const at =
        target.start !== undefined &&
        target.end !== undefined &&
        next.start !== undefined &&
        next.end !== undefined
          ? next.start +
            ((time - target.start) * (next.end - next.start)) / (target.end - target.start)
          : to;

      if (player.getState().duration > 0) player.seek(at);
      else player.seekOnLoad(at);
    }
  }

  return next;
}
