import { Schema } from "effect";

import { distribution } from "../../../tools/render-parity-playback.ts";

export const from = 120;

export const until = 360;

export const expected = until - from;

const windows = [
  { pose: "launch", begin: 0, end: 3, minX: 170, maxX: 285 },
  { pose: "overshoot", begin: 19, end: 23, minX: 875, maxX: 910 },
  { pose: "return", begin: 29, end: 32, minX: 840, maxX: 875 },
  { pose: "settle", begin: 48, end: 53, minX: 832, maxX: 848 },
];

export const probeCount = windows.length * (expected / 60);

export function probeSlot(index: number) {
  const phase = index % 60;
  const slot = windows.findIndex(({ begin, end }) => phase >= begin && phase <= end);

  return slot < 0 ? -1 : Math.floor((index - from) / 60) * windows.length + slot;
}

const Paint = Schema.Struct({
  index: Schema.Int,
  target: Schema.Int,
  at: Schema.Finite,
  width: Schema.Int,
  height: Schema.Int,
  source: Schema.Int,
  copyMs: Schema.Finite,
});

const Probe = Schema.Struct({
  index: Schema.Int,
  modelY: Schema.Finite,
  modelHeight: Schema.Int,
  springX: Schema.Finite,
  springWidth: Schema.Int,
  gray: Schema.Int,
  spill: Schema.Int,
});

export const Playback = Schema.Struct({
  warmupMs: Schema.Finite,
  elapsedMs: Schema.Finite,
  clockFrames: Schema.Int,
  readbackMs: Schema.Finite,
  paints: Schema.Array(Paint),
  probes: Schema.Array(Probe),
});

export type Playback = typeof Playback.Type;

export function cadence(paints: Playback["paints"]) {
  const seen = new Set(paints.map((p) => p.index));
  const missed = Array.from({ length: expected }, (_, i) => from + i).filter((i) => !seen.has(i));
  const gaps: number[][] = [];

  for (const index of missed) {
    const last = gaps.at(-1);

    if (last && last.at(-1) === index - 1) last.push(index);
    else gaps.push([index]);
  }

  return {
    distinct: seen.size,
    skipped: missed.length,
    repeated: paints.length - seen.size,
    gaps,
    intervals: distribution(paints.slice(1).map((p, i) => p.at - paints[i]!.at)),
    wrong: paints.filter((p) => p.source !== p.index),
    stale: paints.filter((p) => p.source >= 0 && p.source < p.index).length,
    ahead: paints.filter((p) => p.source > p.index).length,
    held: paints.filter((p, i) => p.source >= 0 && p.source === paints[i - 1]?.source).length,
  };
}

function checkMotion(probes: Playback["probes"]) {
  const bad = new Set<string>();
  const sampled = new Set<number>();

  for (const p of probes) {
    const phase = p.index % 60;
    const slot = probeSlot(p.index);
    const right = Math.floor(p.index / 60) % 2 === 0;
    const x = right ? p.springX : 1020 - p.springX;
    // At the two half-second keys the projected cube center is 48 px below/above the axis.
    const y = 600 + 48 * (1 - Math.min(phase, 60 - phase) / 15);

    if (p.modelHeight < 340 || p.modelHeight > 440 || Math.abs(p.modelY - y) > 12)
      bad.add("GLB spin_bob");

    if (p.springWidth < 115 || p.springWidth > 145) bad.add("spring missing");

    if (slot < 0 || slot >= probeCount) bad.add("unexpected motion sample");
    else sampled.add(slot);
    const window = windows[slot % windows.length];

    if (window && (x < window.minX || x > window.maxX)) bad.add(`spring ${window.pose}`);

    if (p.gray < 102 || p.gray > 115) bad.add("grade");

    if (p.spill < 12 || p.spill > 62) bad.add("blur outside swatch");
  }

  if (sampled.size !== probeCount) bad.add(`motion sample windows ${sampled.size}/${probeCount}`);

  return [...bad];
}

export function analyzePlayback(trace: Playback) {
  const { paints, probes, clockFrames, warmupMs, elapsedMs } = trace;

  const { distinct, skipped, repeated, gaps, intervals, wrong, stale, ahead, held } =
    cadence(paints);

  const { p50, p95, max } = intervals;
  const dimensions = new Set(paints.map((p) => `${p.width}x${p.height}`));
  const mismatched = paints.filter((p) => p.index !== p.target).length;
  const backwards = paints.slice(1).filter((p, i) => p.index < paints[i]!.index).length;
  const fps = (1000 * distinct) / elapsedMs;
  const copies = distribution(paints.map((p) => p.copyMs));
  const showGaps = gaps.slice(0, 12).map((g) => (g.length === 1 ? g[0] : `${g[0]}–${g.at(-1)}`));
  const longest = Math.max(0, ...gaps.map((g) => g.length));
  const first = paints.at(0);
  const last = paints.at(-1);
  const errors = checkMotion(probes);

  if (dimensions.size !== 1 || !dimensions.has("1080x1920")) errors.push("wrong canvas backing");

  if (warmupMs < 1800 || warmupMs > 2200 || Math.abs(elapsedMs - 4000) > 125)
    errors.push("player clock drift");

  if (fps < 54 || distinct < expected * 0.9) errors.push("below 90% of nominal 60 fps");

  if (
    longest >= 6 ||
    max > 100 ||
    p95 > 36 ||
    !first ||
    !last ||
    first.at - warmupMs > 100 ||
    warmupMs + elapsedMs - last.at > 100
  )
    errors.push("paint stalls (100 ms max, 36 ms p95)");

  if (backwards || mismatched || repeated > expected * 0.05)
    errors.push("unexpected paint sequence");

  if (wrong.length) errors.push("incorrect decoded video frames");

  const lines = [
    `Player.play → CompositionPreview, canvas ${[...dimensions].join(",") || "missing"} @ 60/1, warmup ${warmupMs.toFixed(1)} ms, measured [${from},${until}) ${elapsedMs.toFixed(1)} ms`,
    `Clock targeted ${clockFrames}/${expected}; paint events ${paints.length}, unique ${distinct}/${expected} (${fps.toFixed(2)} fps), skipped ${skipped}, repeated ${repeated}, backwards ${backwards}, wrong clock ${mismatched}`,
    `First/last index ${first?.index ?? "–"}/${last?.index ?? "–"}, gaps ${gaps.length} (longest ${longest} frames, first 12: ${showGaps.join(",") || "none"}); paint interval p50/p95/max ${[p50, p95, max].map((n) => n.toFixed(2)).join("/")} ms`,
    `Canvas barcodes ${paints.length}, wrong ${wrong.length}, stale ${stale}, ahead ${ahead}, consecutive repeats ${held}, unreadable ${wrong.length - ahead - stale}; first mismatches expected→seen: ${
      wrong
        .slice(0, 8)
        .map((p) => `${p.index}→${p.source}`)
        .join(",") || "none"
    }`,
    `Pixel probes (frame:GLB y/spring x) ${probes.map((p) => `${p.index}:${Math.round(p.modelY)}/${Math.round(p.springX)}`).join(" ") || "none"}; gray/blur spill ${probes[0]?.gray ?? "–"}/${probes[0]?.spill ?? "–"}`,
    `Canvas paints, not display scanout. Strip copy enqueue p95/max ${copies.p95.toFixed(2)}/${copies.max.toFixed(2)} ms included; one readback after measurement (${trace.readbackMs.toFixed(2)} ms).`,
  ];

  return { lines, errors };
}
