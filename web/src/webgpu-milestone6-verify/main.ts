import { Schema } from "effect";

import { LiveComposition, totalFrames } from "../../../src/core/composition.ts";
import { apiUrl, q, request } from "../api/client.ts";
import { itemApi } from "../api/items.ts";
import { acquireSharedGpuDevice } from "../lib/gpu/gpu-device.ts";
import type { Report } from "./metrics.ts";
import { panes } from "./panes.ts";
import { mount, playback } from "./playback.ts";
import { instrument } from "./probe.ts";
import { idleRecovery, seeks } from "./seek.ts";

const Truth = Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1023 }))).check(
  Schema.isBetweenLength(330, 330),
);

const Samples = Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 329 })));

async function verify(
  id: string,
  truth: readonly number[],
  samples: readonly number[],
  baseline: boolean,
) {
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname) ||
    new URL(apiUrl("/"), location.href).origin !== location.origin
  )
    throw new Error("Expected an isolated local fixture");

  const signal = AbortSignal.timeout(10_000);

  const [item, doc, handle] = await Promise.all([
    itemApi.item(id, signal),
    request(LiveComposition, `/api/item/composition${q(id)}`, { signal }),
    acquireSharedGpuDevice(),
  ]);

  if (!handle) throw new Error("WebGPU unavailable");
  const { vendor, architecture, isFallbackAdapter } = handle.adapterInfo;
  const adapter = { vendor, architecture, isFallbackAdapter };
  const report: Report = { lines: [], errors: [], captures: [] };
  const { film } = doc;

  if (
    film.width !== 3840 ||
    film.height !== 2160 ||
    film.fps.num !== 30 ||
    film.fps.den !== 1 ||
    totalFrames(film) !== 330 ||
    !Schema.is(Truth)(truth) ||
    !Schema.is(Samples)(samples)
  )
    throw new Error("Unexpected UHD preview fixture");

  async function section(label: string, measure: () => Promise<void>) {
    try {
      await measure();
    } catch {
      report.errors.push(`${label}: measurement failed`);
    }
  }

  const probe = instrument(handle.device, report);
  const run = { doc: { ...doc, id, dir: item.dir }, probe, truth, report };

  try {
    await section("Editor", async () => {
      const stage = mount(run);

      try {
        await section("Playback", () => playback(run, stage, 324));
        const before = report.errors.length;
        await section("Seeks", () => seeks(run, stage));

        if (!baseline && report.errors.length === before)
          await section("Idle expiry", () => idleRecovery(run, stage));
      } finally {
        stage.dispose();
        await probe.released("Editor", "playhead");
      }
    });
    await section("Comparison", () => panes(run));
    await section("Recovery", async () => {
      const stage = mount(run);

      try {
        await section("UHD replay", () => playback(run, stage, 54));
        await seeks(run, stage, samples);
      } finally {
        stage.dispose();
        await probe.released("Recovery", "playhead");
      }
    });
  } finally {
    probe.dispose();
  }

  if (!baseline) {
    await section("Edits", async () => {
      const { measureEdits } = await import("./edits.ts");
      const { lines, errors } = await measureEdits(id);
      report.lines.push(...lines);
      report.errors.push(...errors);
    });
    await section("Matrix", async () => {
      const { measureMatrix } = await import("./matrix.ts");
      const { lines, errors } = await measureMatrix(id);
      report.lines.push(...lines);
      report.errors.push(...errors);
    });
  }

  return { adapter, ...report };
}

declare global {
  interface Window {
    cutfacMilestone6: typeof verify;
  }
}

window.cutfacMilestone6 = verify;
