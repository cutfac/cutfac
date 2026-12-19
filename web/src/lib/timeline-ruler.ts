import { formatEdge } from "./time.ts";
import type { TimelineWindow } from "./timeline-window.ts";

/** Whole seconds between ruler ticks: the smallest step that keeps them about 30 across. */
const TICK_STEPS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];

/** Taller ticks on round seconds a few minor ticks apart, so a glance gives the scale. */
const MAJOR_STEPS = [0.25, 0.5, 1, 5, 10, 30, 60, 300, 600];

/** Round steps a time label can sit on, from 50 ms to an hour. */
const LABEL_STEPS = [...TICK_STEPS, 600, 900, 1800, 3600];

/** Room one `0:00.0` label needs, including the space to its neighbours. */
const LABEL_GAP = 64;

export interface RulerTick {
  readonly at: number;
  readonly major: boolean;
}

export interface RulerLabel {
  readonly at: number;
  readonly text: string;
}

function tickStep(duration: number) {
  return TICK_STEPS.find((candidate) => duration / candidate <= 30) ?? duration / 30;
}

export function rulerTicks(view: TimelineWindow): RulerTick[] {
  const duration = view.end - view.start;

  if (duration <= 0) return [];

  const step = tickStep(duration);
  const major = MAJOR_STEPS.find((candidate) => candidate >= step * 4) ?? step * 5;
  const first = Math.ceil(view.start / step);

  return Array.from(
    { length: Math.floor(view.end / step) - first + 1 },
    (_, index) => (first + index) * step,
  ).map((at) => ({ at, major: at % major === 0 }));
}

function labelStepOf(duration: number, width: number) {
  const needed = Math.max((LABEL_GAP * duration) / width, tickStep(duration));

  return LABEL_STEPS.find((candidate) => candidate >= needed) ?? Math.ceil(needed / 3600) * 3600;
}

/** Time labels along the ruler, far enough apart to never overlap at `width` pixels. */
export function rulerLabels(view: TimelineWindow, width: number): RulerLabel[] {
  const duration = view.end - view.start;

  if (duration <= 0 || width <= 0) return [];

  const step = labelStepOf(duration, width);
  const first = Math.ceil(view.start / step - 1e-9);
  const last = Math.floor(view.end / step + 1e-9);

  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => {
    const at = (first + index) * step;

    return { at, text: formatEdge(at) };
  });
}
