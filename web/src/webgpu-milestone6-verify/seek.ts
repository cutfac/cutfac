import { secondsAt } from "../../../src/core/composition.ts";
import { paintedFrame } from "../lib/frame-paint.ts";
import { stats, verify } from "./metrics.ts";
import type { Run, Stage } from "./playback.ts";

function capture(canvas: HTMLCanvasElement) {
  const image = document.createElement("canvas");
  image.width = 640;
  image.height = 360;
  const ctx = image.getContext("2d");

  if (!ctx) throw new Error("Cannot capture paused canvas");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, image.width, image.height);

  return image.toDataURL("image/png");
}

export async function idleRecovery({ doc, probe, report, truth }: Run, stage: Stage) {
  const { canvas, player, clock, receipt, strip } = stage;
  const index = clock();
  const ctx = new OffscreenCanvas(320, 180).getContext("2d", { willReadFrequently: true });

  if (!ctx) throw new Error("Cannot sample held picture");

  const picture = () => {
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(canvas, 0, 0, 320, 180);

    return ctx.getImageData(0, 0, 320, 180).data;
  };

  const held = () => {
    const shown = paintedFrame(player);

    return (
      player.getState().paused &&
      clock() === index &&
      shown?.canvas === canvas &&
      shown.index === index &&
      canvas.width === 3840 &&
      canvas.height === 2160
    );
  };

  if (!held()) report.errors.push(`Missing held frame ${index} before idle`);
  const before = picture();
  await probe.idle();

  if (!held() || picture().some((value, i) => value !== before[i]))
    report.errors.push(`Mounted idle lost picture or acknowledgement at ${index}`);

  const begin = strip.paints.length;
  const target = 157;

  const ms = await receipt("Idle recovery", target, () =>
    player.seek(secondsAt(doc.film.fps, target)),
  );

  strip.read();
  verify(
    `Post-idle seek ${index} -> ${target} (${ms.toFixed(2)} ms)`,
    strip.paints.slice(begin),
    truth,
    report,
  );
}

export async function seeks(run: Run, stage: Stage, samples?: readonly number[]) {
  const { player, canvas, receipt, strip } = stage;
  const { doc, truth, report } = run;
  const label = samples ? "Remount + capture" : "Random seek";
  const targets = samples ?? [136, 269, 296, 209, 270, 210, 329, 13, 247, 302];

  if (!targets.length) return;
  const seek = (index: number) => player.seek(secondsAt(doc.film.fps, index));
  const elapsed: number[] = [];
  const begin = strip.paints.length;

  for (const index of targets) {
    const ms = await receipt(label, index, () => seek(index));

    if (ms < 0) continue;
    elapsed.push(ms);

    if (
      samples &&
      canvas.width === 3840 &&
      canvas.height === 2160 &&
      paintedFrame(player)?.index === index
    )
      report.captures.push({ index, png: capture(canvas) });
  }

  const end = strip.paints.length;
  strip.read();
  verify(
    `${label} ${elapsed.length}/${targets.length} p50/p95/max ms ${stats(elapsed)};`,
    strip.paints.slice(begin, end),
    truth,
    report,
  );

  if (!samples) {
    const bursts = [
      [5, 187, 66],
      [269, 221, 319, 213],
      [307, 18, 281],
    ];

    const latency: number[] = [];

    for (const burst of bursts) {
      const last = burst.at(-1)!;
      const ms = await receipt("Superseding seek", last, () => burst.forEach(seek));

      if (ms < 0) continue;
      latency.push(ms);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 150));

      if (paintedFrame(player)?.index !== last)
        report.errors.push(`Superseding seek: dropped final target ${last}`);
    }

    strip.read();
    verify(
      `Superseding seeks ${bursts.map((b) => b.join(">")).join(", ")} ${latency.length}/${bursts.length}, p50/p95/max ms ${stats(latency)};`,
      strip.paints.slice(end),
      truth,
      report,
    );
  }
}
