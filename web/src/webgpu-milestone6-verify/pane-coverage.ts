import type { Paint } from "./metrics.ts";

export const frameMs = 1000 / 30;

export const loopMs = 1250;

export const duration = 1800;

// Each pane loops frames 30-67 of the fixture.
const first = 30;

const last = 67;

export interface PaneTiming {
  readonly start: number;
  readonly end: number;
  readonly switches: readonly number[];
  readonly loops: readonly number[];
}

/**
 * One pane's playback against the shared clock: errors for every rule it breaks. Any wrong or
 * off-clock picture fails, acknowledged or not; coverage, gaps and the handoff and loop windows
 * count only correct pictures the preview acknowledged, at their acknowledgement time.
 */
export function paneCoverage(
  events: readonly Paint[],
  truth: readonly number[],
  timing: PaneTiming,
) {
  const { start, end, switches, loops } = timing;
  const loop = loops[0] ?? start + loopMs;
  const errors: string[] = [];
  const times: number[] = [];
  let previous = -1;
  let wrapped = false;
  let stale = 0;
  let wrong = 0;
  let sequence = false;

  for (const p of events) {
    if (p.index !== p.clock || p.source !== truth[p.clock]) stale++;

    if (p.source !== truth[p.index]) wrong++;

    if (!p.ack || p.index !== p.clock || p.source !== truth[p.index]) continue;
    const at = p.ack;

    if (p.clock < first || p.clock > last || at < start || at > end) {
      sequence = true;
      continue;
    }

    if (p.clock < previous) {
      if (
        wrapped ||
        previous < last - 3 ||
        p.clock > first + 3 ||
        Math.abs(at - loop) > 4 * frameMs
      ) {
        sequence = true;
        continue;
      }

      wrapped = true;
    }

    if (p.clock === previous) continue;
    previous = p.clock;
    const elapsed = at - (wrapped ? loop : start);

    if (Math.abs(elapsed - (p.clock - first) * frameMs) > 4 * frameMs) sequence = true;
    times.push(at);
  }

  const expected = Math.max(duration, end - start) / frameMs;
  const fraction = Math.min(1, times.length / expected);
  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  const startup = (times[0] ?? end) - start;
  const tail = end - (times.at(-1) ?? start);
  const max = Math.max(startup, tail, ...gaps);
  const edges = [...switches, loop].toSorted((a, b) => a - b);

  const sides = edges.map((at, i) => {
    const from = Math.max(edges[i - 1] ?? start, at - 200);
    const until = Math.min(edges[i + 1] ?? end, at + 200);
    const before = times.filter((t) => t >= from && t < at).length;
    const after = times.filter((t) => t >= at && t < until).length;

    if (before < 3 || after < 3)
      errors.push(
        `insufficient acknowledged coverage around ${at === loop ? "loop" : "handoff"} (${before}/${after})`,
      );

    return `${before}/${after}`;
  });

  if (wrong || stale)
    errors.push(`${wrong} wrong presented stamps, ${stale} off target clock (including unacked)`);

  if (loops.length !== 1 || Math.abs(loop - start - loopMs) > 4 * frameMs || !wrapped || sequence)
    errors.push("missing loop recovery or out-of-order playback");

  if (fraction < 0.9 || max > 4 * frameMs)
    errors.push(
      `${(fraction * 100).toFixed(1)}% acknowledged coverage, max gap ${max.toFixed(1)} ms`,
    );

  return { times, expected, fraction, gaps, startup, tail, max, sides, stale, errors };
}
