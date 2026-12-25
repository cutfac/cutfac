import { distribution } from "../../../tools/render-parity-playback.ts";
import type { CompositionPaintInput } from "../lib/composition-gpu.ts";
import type { Path } from "./probe.ts";

export interface Report {
  lines: string[];
  errors: string[];
  captures: { index: number; png: string }[];
}

export interface Paint {
  index: number;
  clock: number;
  at: number;
  ack: number;
  width: number;
  height: number;
  path: Path;
  video: string;
  copyMs: number;
  source: number;
}

const stride = 384;

const capacity = 1024;

function stamp(data: Uint8ClampedArray, row: number) {
  const level = (bit: number) => data[4 * (row * stride + (bit + 0.5) * (stride / 12))]!;

  if (level(10) < 190 || level(11) > 40) return -1;
  let id = 0;

  for (let bit = 0; bit < 10; bit++) {
    if (level(bit) >= 190) id += 2 ** bit;
    else if (level(bit) > 40) return -1;
  }

  return id;
}

export function trace(canvas: HTMLCanvasElement, report: Report) {
  const ctx = new OffscreenCanvas(stride, capacity).getContext("2d");

  if (!ctx) throw new Error("Cannot sample preview");
  const paints: Paint[] = [];

  return {
    paints,
    present(index: number, clock: number, path: Path, { video }: CompositionPaintInput) {
      if (paints.length === capacity) return;
      const at = performance.now();
      const { width, height } = canvas;
      ctx.drawImage(canvas, 0, Math.floor(height / 24), width, 1, 0, paints.length, stride, 1);
      const copyMs = performance.now() - at;

      const size = !video
        ? "-"
        : "videoWidth" in video
          ? `${video.videoWidth}x${video.videoHeight}`
          : `${video.displayWidth}x${video.displayHeight}`;

      paints.push({
        index,
        clock,
        at,
        ack: 0,
        width,
        height,
        path,
        video: size,
        copyMs,
        source: -1,
      });
    },
    read() {
      if (!paints.length) return;

      if (paints.length === capacity) report.errors.push("Preview paint limit exceeded");
      const start = performance.now();
      const { data } = ctx.getImageData(0, 0, stride, paints.length);

      for (const [row, paint] of paints.entries()) paint.source = stamp(data, row);

      return performance.now() - start;
    },
  };
}

export function stats(values: number[]) {
  const { p50, p95, max } = distribution(values);

  return [p50, p95, max].map((n) => (Number.isFinite(n) ? n.toFixed(2) : "-")).join("/");
}

export function correctIndices(paints: Paint[], truth: readonly number[]) {
  const correct = new Set<number>();

  for (const p of paints)
    if (p.ack && p.index === p.clock && p.source === truth[p.index]) correct.add(p.index);

  return correct;
}

export function mismatches(paints: Paint[], truth: readonly number[]) {
  const wrong = paints.filter((p) => p.source !== truth[p.index]);
  const ack = wrong.filter((p) => p.ack).length;

  return `${wrong.length}/${ack}/${wrong.length - ack}`;
}

export function verify(label: string, paints: Paint[], truth: readonly number[], report: Report) {
  const receipts = paints.filter((p) => p.ack);
  const wrong = receipts.filter((p) => p.source !== truth[p.index]);
  const offClock = paints.filter((p) => !p.ack && p.source !== truth[p.clock]).length;
  const stale = wrong.filter((p) => p.source >= 0 && p.source < truth[p.index]!).length;
  const unreadable = wrong.filter((p) => p.source < 0).length;
  const late = receipts.filter((p) => p.index !== p.clock).length;
  const native = receipts.filter((p) => p.path === "native").length;
  const decoded = receipts.filter((p) => p.path === "WebCodecs").length;
  const other = receipts.length - native - decoded;
  const sizes = new Set(paints.map((p) => `${p.width}x${p.height}`));
  const samples = wrong.slice(0, 6).map((p) => `${p.index}:${truth[p.index]}>${p.source}`);

  report.lines.push(
    `${label} canvas ${[...sizes].join(",") || "-"}, source ${[...new Set(receipts.map((p) => p.video))].join(",") || "-"}; presented/ack/unack ${paints.length}/${receipts.length}/${paints.length - receipts.length}, wrong stamps ${mismatches(paints, truth)}, ack native/WebCodecs/other ${native}/${decoded}/${other}, wrong clock ${late}, ack stale/ahead/unreadable ${stale}/${wrong.length - stale - unreadable}/${unreadable}, unack stamp vs clock mismatches ${offClock} ${samples.join(",")}`,
  );

  if (!receipts.length || wrong.length || late || other)
    report.errors.push(`${label}: missing, stale or incorrect acknowledgements`);
}

export interface Tick {
  index: number;
  at: number;
}

function intervals(times: number[]) {
  return times.slice(1).map((at, i) => at - times[i]!);
}

export function cadence(
  label: string,
  paints: Paint[],
  ticks: Tick[],
  from: number,
  until: number,
  truth: readonly number[],
  report: Report,
) {
  const inRange = (i: number) => i >= from && i < until;
  const clock = new Set<number>();

  for (const tick of ticks) if (inRange(tick.index)) clock.add(tick.index);
  const start = ticks.find((tick) => tick.index >= from)?.at;
  const end = ticks.find((tick) => tick.index >= until)?.at;
  const elapsed = start !== undefined && end !== undefined ? end - start : 0;
  const expected = until - from;
  const nominal = expected * (1000 / 30);
  const window = paints.filter((p) => inRange(p.clock) && inRange(p.index));
  const presented = new Set(window.map((p) => p.index));
  const ack = window.filter((p) => p.ack);
  const unique = new Set(ack.map((p) => p.index));
  const correct = correctIndices(ack, truth);

  const decoded = correctIndices(
    ack.filter((p) => p.path === "WebCodecs"),
    truth,
  );

  const times = ack.map((p) => p.ack);
  const gaps = intervals(times);
  const { max, p95 } = distribution(gaps);
  const rate = (n: number) => (1000 * n) / Math.max(elapsed, nominal);
  const repeated = ack.length - unique.size;
  const backwards = ack.slice(1).filter((p, i) => p.index < ack[i]!.index).length;
  const full = ack.filter((p) => p.width === 3840 && p.height === 2160).length;
  const distinct = [...unique].toSorted((a, b) => a - b);
  const longest = Math.max(...intervals([from - 1, ...distinct, until])) - 1;

  report.lines.push(
    `${label} [${from},${until}) wall ${elapsed.toFixed(1)} ms; distinct clock/presented/ack/correct ${clock.size}/${presented.size}/${unique.size}/${correct.size} of ${expected}, fps ${[clock.size, presented.size, unique.size, correct.size].map((n) => rate(n).toFixed(2)).join("/")}, correct WebCodecs ${decoded.size}, wrong stamps presented/ack/unack ${mismatches(window, truth)}, full backing ${full}/${ack.length}, repeated ${repeated}, backwards ${backwards}, longest gap ${longest} frames; p50/p95/max ms presentation interval ${stats(intervals(window.map((p) => p.at)))}, ack interval ${stats(gaps)}, strip enqueue ${stats(window.map((p) => p.copyMs))}`,
  );

  if (Math.abs(elapsed - nominal) > 125) report.errors.push(`${label}: clock drift`);

  if (!decoded.size) report.errors.push(`${label}: no correct WebCodecs acknowledgement in window`);

  if (rate(correct.size) < 27 || correct.size < expected * 0.9)
    report.errors.push(`${label}: below 90% of 30 fps`);

  if (
    backwards ||
    repeated > expected * 0.05 ||
    longest >= 6 ||
    max > 100 ||
    p95 > 72 ||
    !times.length ||
    times[0]! - (start ?? 0) > 100 ||
    (end ?? 0) - times.at(-1)! > 100
  )
    report.errors.push(`${label}: stalls or unexpected paint sequence`);

  if (from === 45 && ack.some((p) => p.video !== "3840x2160" || p.width < 1920 || p.height < 1080))
    report.errors.push(`${label}: missing UHD source or sub-HD playback`);
}
