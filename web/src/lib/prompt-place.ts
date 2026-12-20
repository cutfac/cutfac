interface PromptSpace {
  readonly selectionTop: number;
  readonly selectionBottom: number;
  readonly paneHeight: number;
  readonly barHeight: number;
  readonly promptHeight: number;
  readonly gap: number;
  readonly aboveBlocked?: boolean;
}

export function promptPlacement({
  selectionTop,
  selectionBottom,
  paneHeight,
  barHeight,
  promptHeight,
  gap,
  aboveBlocked = false,
}: PromptSpace) {
  const below = selectionBottom + gap;
  const above = selectionTop - gap - barHeight;
  const overflow = Math.max(0, below + promptHeight - paneHeight);
  const stack = aboveBlocked || above < overflow;
  const promptTop = stack ? below + barHeight + gap : below;

  return {
    bar: stack ? "below" : "above",
    barTop: stack ? below : above,
    promptTop,
    panBy: Math.max(0, Math.min(selectionTop, promptTop + promptHeight - paneHeight)),
  } as const;
}
