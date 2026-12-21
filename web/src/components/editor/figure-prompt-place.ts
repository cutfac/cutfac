import { promptPlacement } from "../../lib/prompt-place.ts";

type PromptSpace = Parameters<typeof promptPlacement>[0];

/**
 * Where the prompt goes when the board must not pan, as for a figure selection: below the
 * selection when it fits, else flipped above it, else pinned to the pane's bottom edge.
 */
export function figurePromptPlacement(space: PromptSpace) {
  const { barTop, promptTop } = promptPlacement(space);
  const { selectionTop, paneHeight, barHeight, promptHeight, gap } = space;

  if (promptTop + promptHeight <= paneHeight) return { barTop, promptTop };
  const flipped = selectionTop - gap - promptHeight;

  if (flipped - gap - barHeight >= gap)
    return { barTop: flipped - gap - barHeight, promptTop: flipped };
  const pinned = Math.max(gap * 2 + barHeight, Math.min(promptTop, paneHeight - promptHeight));

  return { barTop: pinned - gap - barHeight, promptTop: pinned };
}
