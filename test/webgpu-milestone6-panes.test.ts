import { expect, test } from "bun:test";

import type { Paint } from "../web/src/webgpu-milestone6-verify/metrics.ts";
import {
  frameMs,
  loopMs,
  paneCoverage,
} from "../web/src/webgpu-milestone6-verify/pane-coverage.ts";

const truth = Array.from({ length: 330 }, (_, i) => i);

const timing = { start: 1000, end: 2800, switches: [1500, 2050], loops: [1000 + loopMs] };

// One pane playing frames 30-67 on the shared clock at 30 fps and wrapping at 1250 ms.
function playback(change: (paint: Paint, i: number) => Partial<Paint> = () => ({})) {
  return Array.from({ length: 54 }, (_, i): Paint => {
    const t = i * frameMs;
    const clock = 30 + Math.floor((t < loopMs ? t : t - loopMs) / frameMs);
    const at = timing.start + t + 1;

    const paint = {
      index: clock,
      clock,
      at,
      ack: at + 0.2,
      width: 704,
      height: 396,
      path: "WebCodecs" as const,
      video: "3840x2160",
      copyMs: 0,
      source: truth[clock]!,
    };

    return { ...paint, ...change(paint, i) };
  });
}

test("a pane acknowledging every correct frame on the shared clock passes", () => {
  expect(paneCoverage(playback(), truth, timing).errors).toEqual([]);
});

test.each([
  ["no acknowledgement", () => ({ ack: 0 })],
  ["only every third frame acknowledged", (_: Paint, i: number) => (i % 3 ? { ack: 0 } : {})],
  [
    "a 200 ms stretch without acknowledgements",
    (_: Paint, i: number) => (i >= 20 && i < 26 ? { ack: 0 } : {}),
  ],
  [
    "a wrong unacknowledged picture",
    (p: Paint, i: number) => (i === 40 ? { ack: 0, source: p.source + 1 } : {}),
  ],
] as const)("a pane showing correct pictures with %s fails", (_, change) => {
  expect(paneCoverage(playback(change), truth, timing).errors).not.toEqual([]);
});
