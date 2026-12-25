import { Result } from "effect";

import type { ClipCommand } from "../../../src/core/clipCommands.ts";
import {
  frameAt,
  secondsAt,
  timeline,
  type LiveComposition,
} from "../../../src/core/composition.ts";
import { distribution } from "../../../tools/render-parity-playback.ts";
import { previewCommand } from "../lib/clip-edit.ts";
import { CompositionPreview, type LiveFilm } from "../lib/composition-preview.ts";
import { EditorPreviews } from "../lib/editor-previews.ts";
import { EditorSession } from "../lib/editor-session.ts";
import { onFramePainted, paintedFrame } from "../lib/frame-paint.ts";
import { graphicsAt } from "../lib/layer-hit.ts";

export type Report = { lines: string[]; errors: string[] };

export async function bounded<T>(work: Promise<T>, label: string, ms = 12_000) {
  let timer = 0;

  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error(`${label} timed out`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const shift = -540;

export function pair(values: number[]) {
  const { p50, p95 } = distribution(values);

  return `${p50.toFixed(2)}/${p95.toFixed(2)}`;
}

export function marker(doc: LiveComposition, index: number) {
  const at = secondsAt(doc.film.fps, index);
  const graphic = graphicsAt(doc.film, at).find(({ layer }) => layer.id === "marker");

  if (graphic?.layer.kind !== "box") throw new Error(`No marker at ${index}`);

  return graphic;
}

export function move(doc: LiveFilm, index: number, dy: number): ClipCommand {
  const { sceneId, range } = marker(doc, index);

  return { kind: "move", sceneId, range, layerId: "marker", dx: 0, dy };
}

export function mountEdits(doc: LiveFilm, report: Report) {
  const pixels = new OffscreenCanvas(2, 1).getContext("2d", { willReadFrequently: true });

  if (!pixels) throw new Error("No edit readback surface");
  const previews = new EditorPreviews();
  const session = new EditorSession(previews);
  const { player } = session;
  const { width, height, fps } = doc.film;
  const canvas = document.createElement("canvas");
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  document.body.append(canvas);
  const clock = () => frameAt(fps, player.position);
  let hits = 0;
  const get = previews.footage.get.bind(previews.footage);
  previews.footage.get = (key) => {
    const still = get(key);

    if (still) hits++;

    return still;
  };

  player.restore(secondsAt(fps, 60), true);

  const preview = new CompositionPreview(
    canvas,
    player,
    (failed, reason) => {
      if (failed) report.errors.push(`Edit preview ${reason ?? "failed"} at ${clock()}`);
    },
    undefined,
    previews,
  );

  async function paint(label: string, action: () => void, accept = (_index: number) => true) {
    const next = Promise.withResolvers<{ index: number; at: number; hits: number }>();
    const before = hits;

    const off = onFramePainted(player, () => {
      const at = performance.now();
      const frame = paintedFrame(player);

      if (frame?.canvas === canvas && frame.index === clock() && accept(frame.index))
        next.resolve({ index: frame.index, at, hits: hits - before });
    });

    try {
      const start = performance.now();
      action();
      const returned = performance.now() - start;
      const frame = await bounded(next.promise, label);

      return { start, returned, held: frame.at - start, index: frame.index, hits: frame.hits };
    } finally {
      off();
    }
  }

  const check = (index: number, moved: boolean, paused = true, dy = shift) => {
    const current = paintedFrame(player);

    if (
      current?.canvas !== canvas ||
      current.index !== index ||
      clock() !== index ||
      player.getState().paused !== paused ||
      (paused && (canvas.width !== width || canvas.height !== height))
    )
      throw new Error(`Wrong edit canvas, play state or held frame at ${index}`);

    const { bounds } = marker(doc, index);
    const x = Math.floor(((bounds.x + bounds.width / 2) * canvas.width) / width);

    for (const slot of [0, 1]) {
      const y = Math.floor(((bounds.y + bounds.height / 2 + dy * slot) * canvas.height) / height);

      pixels.drawImage(canvas, x, y, 1, 1, slot, 0, 1, 1);
    }

    const { data } = pixels.getImageData(0, 0, 2, 1);
    const green = (i: number) => data[i + 1]! > data[i]! + 110 && data[i + 1]! > data[i + 2]! + 55;

    if (green(0) === moved || green(4) !== moved)
      throw new Error(
        `Marker pixels at ${index} did not match ${moved ? "moved" : "original"} pose: ${data.join(",")}`,
      );
  };

  return {
    session,
    player,
    preview,
    clock,
    paint,
    check,
    dispose() {
      preview.dispose();
      previews.dispose();
      canvas.remove();
      canvas.width = 0;
    },
  };
}

export type Stage = ReturnType<typeof mountEdits>;

export const estimate = () =>
  bounded(
    new Promise<number>((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    "Edit double rAF",
    2000,
  );

export async function transforms(stage: Stage, doc: LiveFilm, cached: boolean, report: Report) {
  const { player, preview, clock, paint, check } = stage;

  const label = cached
    ? "Local 2D (same video, plain box; no GLB/styles/FX)"
    : "Mixed WebGPU (GLB/styles/FX)";

  const samples = [];
  const indices = timeline(doc.film).map(({ from }) => (from === 0 ? 60 : from + 18));

  for (const index of indices) {
    const time = secondsAt(doc.film.fps, index);
    await paint(
      `${label} warm ${index}`,
      () => {
        if (clock() !== index) player.seek(time);
        else preview.update(doc);
      },
      (i) => i === index,
    );
    check(index, false);

    for (let sample = 0; sample < 20; sample++) {
      const up = sample % 2 === 0;
      const change = move(doc, index, up ? shift : 0);

      const result = await paint(`${label} move ${index}`, () => {
        const draft = previewCommand(doc, change);

        if (Result.isFailure(draft)) throw new Error("Move rejected");
        preview.update(draft.success);
      });

      check(index, up);
      const read = performance.now() - result.start;
      const shown = (await estimate()) - result.start;

      if (
        player.position !== time ||
        !player.getState().paused ||
        paintedFrame(player)?.index !== index
      )
        throw new Error(`Drag changed the paused playhead at ${index}`);
      samples.push({ ...result, read, shown });
    }
  }

  const hits = samples.filter((s) => s.hits > 0).length;
  const held = samples.map((s) => s.held);
  report.lines.push(
    `${label} paused moves @ ${indices.join(",")}: ${samples.length} pixel flips, ${hits} footage hits; p50/p95 ms return ${pair(samples.map((s) => s.returned))}, held ${pair(held)} (${held.filter((n) => n < 16).length}/${samples.length} <16 ms), read ${pair(samples.map((s) => s.read))}, 2rAF ${pair(samples.map((s) => s.shown))}`,
  );

  if (cached && hits !== samples.length)
    report.errors.push("Not all plain moves hit the video cache");

  if (cached && distribution(held).p95 >= 16)
    report.errors.push("Cached move to held paint p95 >=16 ms");
}
