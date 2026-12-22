import { promptPlacement } from "../../lib/prompt-place.ts";

type PromptSpace = Parameters<typeof promptPlacement>[0];

export interface PromptRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface FigurePromptSpace extends PromptSpace {
  readonly left?: number;
  readonly barWidth?: number;
  readonly promptWidth?: number;
  readonly occluders?: readonly PromptRect[];
}

export interface PanningPromptPlacement {
  readonly barTop: number;
  readonly promptTop: number;
  readonly panBy: number;
}

interface Arrangement {
  readonly barTop: number;
  readonly promptTop: number;
}

const CLEARANCE = 4;

function overlap(rect: PromptRect, occluders: readonly PromptRect[]): number {
  let area = 0;

  for (const other of occluders) {
    const width =
      Math.min(rect.right, other.right + CLEARANCE) - Math.max(rect.left, other.left - CLEARANCE);

    const height =
      Math.min(rect.bottom, other.bottom + CLEARANCE) - Math.max(rect.top, other.top - CLEARANCE);

    if (width > 0 && height > 0) area += width * height;
  }

  return area;
}

function place(space: FigurePromptSpace, panning: boolean): PanningPromptPlacement {
  const { selectionTop, selectionBottom, paneHeight, barHeight, promptHeight, gap } = space;
  const aboveBlocked = space.aboveBlocked ?? false;
  const { left, barWidth, promptWidth, occluders } = space;

  const rects =
    occluders !== undefined &&
    left !== undefined &&
    barWidth !== undefined &&
    promptWidth !== undefined
      ? {
          bar: (top: number): PromptRect => ({
            left,
            top,
            right: left + barWidth,
            bottom: top + barHeight,
          }),
          prompt: (top: number): PromptRect => ({
            left,
            top,
            right: left + promptWidth,
            bottom: top + promptHeight,
          }),
          occluders,
        }
      : undefined;

  const area = (barTop: number, promptTop: number) =>
    rects === undefined
      ? 0
      : overlap(rects.bar(barTop), rects.occluders) +
        overlap(rects.prompt(promptTop), rects.occluders);

  const split: Arrangement = {
    barTop: selectionTop - gap - barHeight,
    promptTop: selectionBottom + gap,
  };

  const stacked: Arrangement = {
    barTop: selectionBottom + gap,
    promptTop: selectionBottom + gap + barHeight + gap,
  };

  const flippedPromptTop = selectionTop - gap - promptHeight;

  const flipped: Arrangement = {
    barTop: flippedPromptTop - gap - barHeight,
    promptTop: flippedPromptTop,
  };

  const inPane = (candidate: Arrangement) => candidate.promptTop + promptHeight <= paneHeight;

  const panByFor = (promptTop: number) =>
    Math.max(0, Math.min(selectionTop, promptTop + promptHeight - paneHeight));

  const afterPan = (candidate: Arrangement) => {
    const panBy = panByFor(candidate.promptTop);
    const top = Math.min(candidate.barTop, candidate.promptTop) - panBy;

    const bottom =
      Math.max(candidate.barTop + barHeight, candidate.promptTop + promptHeight) - panBy;

    return { topVisible: top >= 0, visible: top >= 0 && bottom <= paneHeight };
  };

  const hasRects = rects !== undefined;
  const splitAllowed = !aboveBlocked || hasRects;
  const splitFits = splitAllowed && split.barTop >= 0 && inPane(split);
  const splitStrict = splitFits && split.barTop >= gap;
  const crampedSplit = splitFits && split.barTop < gap;
  const stackedFits = stacked.barTop >= gap && inPane(stacked);
  const flippedFits = flipped.barTop >= gap && inPane(flipped);

  interface Fit {
    readonly candidate: Arrangement;
    readonly visible: boolean;
  }

  const fits: Fit[] = [];

  if (panning) {
    const add = (candidate: Arrangement) => {
      const pan = afterPan(candidate);

      if (pan.topVisible) fits.push({ candidate, visible: pan.visible });
    };

    if (aboveBlocked && hasRects) {
      if (stacked.barTop >= 0) add(stacked);

      if (flipped.barTop >= gap) add(flipped);

      if (splitAllowed && split.barTop >= 0) add(split);
    } else {
      if (splitAllowed && split.barTop >= 0) add(split);

      if (stacked.barTop >= 0) add(stacked);

      if (flipped.barTop >= gap) add(flipped);
    }
  } else if (aboveBlocked && hasRects) {
    for (const candidate of [
      ...(stackedFits ? [stacked] : []),
      ...(flippedFits ? [flipped] : []),
      ...(splitFits ? [split] : []),
    ])
      fits.push({ candidate, visible: true });
  } else {
    for (const candidate of [
      ...(splitStrict ? [split] : []),
      ...(stackedFits ? [stacked] : []),
      ...(crampedSplit ? [split] : []),
      ...(flippedFits ? [flipped] : []),
    ])
      fits.push({ candidate, visible: true });
  }

  const visibleFits = fits.filter((fit) => fit.visible);
  const pool = panning ? visibleFits : fits;

  let best: Arrangement | undefined;
  let bestArea = Infinity;

  for (const fit of pool) {
    const candidateArea = area(fit.candidate.barTop, fit.candidate.promptTop);

    if (candidateArea < bestArea) {
      best = fit.candidate;
      bestArea = candidateArea;
    }
  }

  if (best !== undefined) {
    return {
      ...best,
      panBy: panning ? panByFor(best.promptTop) : 0,
    };
  }

  const placement = promptPlacement(space);

  const pinned = Math.max(
    gap * 2 + barHeight,
    Math.min(placement.promptTop, paneHeight - promptHeight),
  );

  return {
    barTop: pinned - gap - barHeight,
    promptTop: pinned,
    panBy: panning ? panByFor(pinned) : 0,
  };
}

/** Where the prompt goes when the board must not pan: clear of occluders and inside the pane. */
export function figurePromptPlacement(space: FigurePromptSpace) {
  const { barTop, promptTop } = place(space, false);

  return { barTop, promptTop };
}

/** Where the prompt goes when the board may pan: clear of occluders, panning only when needed. */
export function panningPromptPlacement(space: FigurePromptSpace): PanningPromptPlacement {
  return place(space, true);
}
