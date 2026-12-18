import { Option } from "effect";

import { resolveAnchor } from "../../../src/core/clipSelection.ts";
import { secondsAt, type Composition } from "../../../src/core/composition.ts";
import type { SelectionAnchor } from "../../../src/core/compositionTime.ts";
import { anchorOf, type Target } from "./target.ts";

/** Where one video plays side by side, in its own seconds. */
export interface PlayWindow {
  readonly start: number;
  readonly end: number;
}

/**
 * Where each video side by side plays: all from the same start, each to the end of its own take
 * on the part the request pointed at. A take of a different length moved what comes after the
 * part by that much, so a part ends that much later or sooner in it than in the `original`.
 * Without a part, each plays from where the edit shows to its own end.
 */
export function playWindows(
  target: Target,
  durations: ReadonlyArray<number>,
  original: number | undefined,
  selection?: { anchor: SelectionAnchor; films: readonly Composition[] },
): ReadonlyArray<PlayWindow> {
  const { start, end } = target;
  const from = start ?? anchorOf(target) ?? 0;
  const base = original === undefined ? undefined : durations[original];

  return durations.map((duration, i) => {
    const film = selection?.films[i];

    if (selection && film) {
      const { fps, spans } = selection.anchor;
      const resolved = resolveAnchor(film, { fps, spans });

      if (Option.isSome(resolved)) {
        const range = resolved.value.range;

        return {
          start: secondsAt(film.fps, range.from),
          end: end === undefined ? duration : secondsAt(film.fps, range.until),
        };
      }
    }

    const shift = base === undefined ? 0 : duration - base;
    const until = start === undefined || end === undefined ? duration : end + shift;
    const begin = Math.min(from, duration);

    return { start: begin, end: Math.min(Math.max(until, begin), duration) };
  });
}
