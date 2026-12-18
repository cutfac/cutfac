import { Option, Schema } from "effect";

import { anchorSelection } from "../../../src/core/clipSelection.ts";
import type { LiveComposition } from "../../../src/core/composition.ts";
import { SelectionAnchor } from "../../../src/core/compositionTime.ts";
import { Region } from "../../../src/core/schema.ts";
import type { Player } from "./player.ts";
import { anchorOf, projectTarget, type Target } from "./target.ts";

const seconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const selected = Schema.Struct({
  lost: Schema.optionalKey(Schema.Literal(true)),
  start: Schema.optionalKey(seconds),
  end: Schema.optionalKey(seconds),
  region: Schema.optionalKey(Region),
}).check(
  Schema.makeFilter((t) => t.end === undefined || (t.start !== undefined && t.end > t.start)),
);

export const SavedSelection = Schema.Struct({
  revision: Schema.String,
  output: Schema.String,
  anchor: SelectionAnchor,
  original: Schema.optionalKey(selected),
});

type SavedSelection = typeof SavedSelection.Type;

export function rememberTarget(
  doc: LiveComposition | null | undefined,
  { media, target }: { media: string | undefined; target: Target },
) {
  if (!doc || (media && media !== doc.film.output)) return Option.none<SavedSelection>();

  return Option.map(anchorSelection(doc.film, target), (anchor) => ({
    revision: doc.revision,
    output: doc.film.output,
    anchor,
    original: target,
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
  const next = projectTarget(saved.original ?? target, doc.film, saved.anchor);

  if (next.lost || player.getState().duration > 0) return next;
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

      player.seekOnLoad(at);
    }
  }

  return next;
}
