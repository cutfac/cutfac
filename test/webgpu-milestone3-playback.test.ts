import { expect, test } from "bun:test";

import { cadence } from "../web/src/webgpu-milestone3-verify/playback-metrics.ts";

test("repaints cannot fill missing ends of the fixed playback window or hide a stale picture", () => {
  const paints = Array.from({ length: 240 }, (_, i) => {
    const index = Math.max(121, Math.min(358, i + 120));

    return {
      index,
      target: index,
      at: i * (1000 / 60),
      source: index === 200 ? 199 : index,
      width: 1080,
      height: 1920,
      copyMs: 0,
    };
  });

  const measured = cadence(paints);

  expect(measured.distinct).toBe(238);
  expect(measured.skipped).toBe(2);
  expect(measured.gaps).toEqual([[120], [359]]);
  expect(measured.repeated).toBe(2);
  expect(measured.held).toBe(3);
  expect(measured.stale).toBe(1);
  expect(measured.wrong.map((p) => p.index)).toEqual([200]);
});
