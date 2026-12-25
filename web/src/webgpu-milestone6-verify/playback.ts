import { frameAt } from "../../../src/core/composition.ts";
import { CompositionPreview, type LiveFilm } from "../lib/composition-preview.ts";
import { onFramePainted, paintedFrame } from "../lib/frame-paint.ts";
import { Player } from "../lib/player.ts";
import { cadence, correctIndices, trace, verify, type Report, type Tick } from "./metrics.ts";
import type { Probe } from "./probe.ts";

export interface Run {
  doc: LiveFilm;
  probe: Probe;
  truth: readonly number[];
  report: Report;
}

export function mount({ doc, probe, report }: Run, width = 3840, budget?: number) {
  const canvas = document.createElement("canvas");
  canvas.style.width = `${width}px`;
  canvas.style.height = `${(width * 9) / 16}px`;
  document.body.append(canvas);
  const player = new Player();
  const live = structuredClone(doc);
  const clock = () => Math.min(329, frameAt(live.film.fps, player.getState().time));
  const strip = trace(canvas, report);

  const preview = new CompositionPreview(
    canvas,
    player,
    (failed, reason) => {
      if (failed) report.errors.push(`Preview ${reason ?? "failure"} at ${clock()}`);
    },
    budget,
    undefined,
    undefined,
    budget === undefined ? "playhead" : "comparison",
  );

  let invalid = 0;

  const unwatch = probe.observe(live, (index, path, input) => {
    try {
      strip.present(index, clock(), path, input);
    } catch {
      invalid++;
    }
  });

  const unsubscribe = onFramePainted(player, () => {
    const shown = paintedFrame(player);
    const last = strip.paints.at(-1);

    if (
      !shown ||
      shown.canvas !== canvas ||
      shown.fps.num !== 30 ||
      shown.fps.den !== 1 ||
      !last ||
      last.ack ||
      shown.index !== last.index
    ) {
      invalid++;

      return;
    }

    last.ack = performance.now();

    if (shown.index !== clock()) invalid++;
  });

  async function receipt(label: string, index: number, action: () => void, timeout = 2000) {
    const start = performance.now();
    const begin = strip.paints.length;
    let off: (() => void) | undefined;
    let timer = 0;

    try {
      const ms = await new Promise<number>((resolve) => {
        timer = window.setTimeout(() => resolve(-1), timeout);
        off = onFramePainted(player, () => {
          const last = strip.paints.at(-1);

          if (
            strip.paints.length > begin &&
            last?.ack &&
            last.index === index &&
            player.getState().paused
          )
            resolve(last.ack - start);
        });
        action();
      });

      if (ms < 0) report.errors.push(`${label} ${index}: no acknowledgement in ${timeout} ms`);
      else if (
        canvas.width !== 3840 ||
        canvas.height !== 2160 ||
        paintedFrame(player)?.index !== index
      )
        report.errors.push(`${label} ${index}: full-size paused frame not restored`);

      return ms;
    } finally {
      off?.();
      clearTimeout(timer);
    }
  }

  return {
    player,
    canvas,
    clock,
    strip,
    receipt,
    update: () => preview.update(live),
    dispose() {
      unsubscribe();
      unwatch();
      preview.dispose();
      canvas.remove();
      canvas.width = 0;

      if (invalid)
        report.errors.push(`${invalid} acknowledgements without a fresh matching render and clock`);
    },
  };
}

export type Stage = ReturnType<typeof mount>;

export async function playback(run: Run, stage: Stage, stopAt: 54 | 324) {
  const { player, strip, clock, receipt } = stage;
  const { report, truth } = run;
  player.toggleMute();
  const boot = await receipt("Initial preview", 0, stage.update, 8000);
  const ticks: Tick[] = [];
  const first = strip.paints.length;
  const start = performance.now();
  let off: (() => void) | undefined;
  let timer = 0;

  try {
    await new Promise<void>((resolve) => {
      timer = window.setTimeout(
        () => {
          report.errors.push(`Playback timeout at ${clock()}`);
          resolve();
        },
        stopAt === 324 ? 18_000 : 5000,
      );
      off = player.subscribe(() => {
        const index = clock();

        if (ticks.at(-1)?.index !== index) ticks.push({ index, at: performance.now() });

        if (index >= stopAt) resolve();
      });
      player.play();
    });
  } finally {
    clearTimeout(timer);
    off?.();
  }

  const playing = strip.paints.slice(first);
  const index = clock();
  const recovery = await receipt("Pause", index, () => player.pause());
  const read = strip.read() ?? 0;
  const warmup = (ticks.find((t) => t.index >= 45)?.at ?? start) - start;

  const paused = strip.paints.slice(first + playing.length);
  const latency = recovery < 0 ? "timeout" : `${recovery.toFixed(2)} ms`;
  verify(`Pause at ${index} (${latency})`, paused, truth, report);

  if (stage.canvas.clientWidth !== 3840 || stage.canvas.clientHeight !== 2160)
    report.errors.push("Expected full-size UHD CSS canvas");

  if (stopAt === 54) {
    verify("UHD replay after comparison", playing, truth, report);

    if (correctIndices(playing, truth).size < 30)
      report.errors.push("Playback did not recover after comparison");

    return;
  }

  report.lines.push(
    `Player.play + CompositionPreview CSS ${stage.canvas.clientWidth}x${stage.canvas.clientHeight} DPR ${devicePixelRatio}; boot ${boot.toFixed(1)} ms, warmup ${warmup.toFixed(1)} ms. Canvas presentations, not scanout; fps denominator max(wall, nominal). One post-play strip read ${read.toFixed(2)} ms`,
  );

  if (warmup < 1300 || warmup > 1700) report.errors.push("Player warmup drift");

  const ranges = [
    ["AVC MP4", 0, 210, 45, 195],
    ["AVC MOV 1.25x", 210, 270, 210, 270],
    ["VP9 WebM 0.75x", 270, 324, 270, 324],
  ] as const;

  for (const [label, from, until, begin, end] of ranges) {
    verify(
      label,
      playing.filter((p) => p.clock >= from && p.clock < until),
      truth,
      report,
    );
    cadence(label, playing, ticks, begin, end, truth, report);
  }
}
