export type DrawLock = "previewing" | "comparing" | "editing";

/** Why the draw tools are off when the board's mode holds them, not a moment's work. */
export function drawLock(mode: {
  readonly previewing: boolean;
  readonly comparing: boolean;
  readonly layoutLocked: boolean;
  readonly pan: boolean;
}): DrawLock | undefined {
  if (mode.previewing) return "previewing";

  if (!mode.layoutLocked || mode.pan) return undefined;

  return mode.comparing ? "comparing" : "editing";
}
