import { playWindows, syncComparison } from "../lib/side-by-side.ts";
import { correctIndices, mismatches, stats, verify, type Paint } from "./metrics.ts";
import { duration, frameMs, paneCoverage, type PaneTiming } from "./pane-coverage.ts";
import { mount, type Run, type Stage } from "./playback.ts";

const markerY = [540, 1080, 1728];

const firstShotFrames = 150;

type Handoff = readonly [ms: number, hear: number];

type Offset = 0 | 30 | 60;

type LaneOffsets = readonly [Offset, Offset, Offset];

type Round = {
  readonly handoffs: readonly Handoff[];
  readonly offsets: LaneOffsets | undefined;
};

const handoffA: readonly Handoff[] = [
  [500, 0],
  [1050, 2],
];

const handoffB: readonly Handoff[] = [
  [500, 2],
  [1450, 0],
];

const rounds: readonly Round[] = [
  { handoffs: [], offsets: undefined },
  { handoffs: handoffA, offsets: undefined },
  { handoffs: handoffB, offsets: undefined },
  { handoffs: handoffA, offsets: [0, 0, 30] },
  { handoffs: handoffB, offsets: [0, 30, 60] },
];

async function play(stages: Stage[], round: number, handoffs: readonly Handoff[], run: Run) {
  const players = stages.map((stage) => stage.player);
  const switches: number[] = [];
  const audible = ["1"];
  const loops = stages.map(() => Array<number>());
  let selected = 1;

  const select = (hear: number) => {
    selected = hear;
    syncComparison(players, hear, true);

    for (const [i, player] of players.entries()) {
      const state = player.getState();

      if (state.paused || state.muted !== (i !== hear))
        run.report.errors.push(
          `Comparison ${round} pane ${i}: failed playback with audible ${hear}`,
        );
    }
  };

  const off = stages.map((stage, i) => {
    let last = stage.clock();

    return stage.player.subscribe(() => {
      const clock = stage.clock();

      if (clock < last) loops[i]!.push(performance.now());
      last = clock;
    });
  });

  const start = performance.now();

  const until = (ms: number) =>
    new Promise<void>((resolve) =>
      window.setTimeout(resolve, Math.max(0, start + ms - performance.now())),
    );

  try {
    if (Math.max(1, ...handoffs.map(([, hear]) => hear)) >= stages.length)
      throw new Error("Comparison handoff to a missing pane");
    select(1);

    for (const [ms, hear] of handoffs) {
      await until(ms);
      const at = performance.now();
      switches.push(at);
      audible.push(`${hear}@${Math.round(at - start)}`);
      select(hear);
    }

    await until(duration);

    return {
      start,
      end: performance.now(),
      switches,
      loops,
      audible: audible.join(">"),
      stop: () => syncComparison(players, selected, false),
    };
  } finally {
    for (const unsubscribe of off) unsubscribe();
  }
}

function coverage(
  run: Run,
  label: string,
  pane: number,
  events: Paint[],
  truth: readonly number[],
  timing: Omit<PaneTiming, "loops"> & { loops: readonly (readonly number[])[] },
) {
  const measured = paneCoverage(events, truth, { ...timing, loops: timing.loops[pane]! });
  const { times, expected, fraction, gaps, startup, tail, sides } = measured;

  for (const error of measured.errors) run.report.errors.push(`${label} pane ${pane}: ${error}`);

  const detail = `${pane}: ${times.length}/${expected.toFixed(1)} (${(fraction * 100).toFixed(1)}%), ${stats(gaps)}, ${startup.toFixed(1)}/${tail.toFixed(1)}, ${sides.join(",")}`;

  return { ...measured, detail };
}

function variant(run: Run, y: number, offset?: number): Run {
  const { doc } = run;

  const scenes = doc.film.scenes.map((scene, index) => {
    const layers = scene.layers.map((layer) =>
      layer.kind === "box" && layer.id === "marker" ? { ...layer, y } : layer,
    );

    if (index === 0 && offset !== undefined && scene.video)
      return {
        ...scene,
        frames: firstShotFrames,
        video: { ...scene.video, offset: (scene.video.offset ?? 0) + offset },
        layers,
      };

    return { ...scene, layers };
  });

  return { ...run, doc: { ...doc, film: { ...doc.film, scenes } } };
}

// Freeze each playing canvas before pause can replace it with a freshly rendered still.
function freezeMarkers(stages: Stage[]) {
  const width = 384;
  const height = stages.length * markerY.length;
  const ctx = new OffscreenCanvas(width, height).getContext("2d");

  if (!ctx) throw new Error("Cannot sample comparison markers");

  for (const [i, { canvas }] of stages.entries())
    for (const [j, y] of markerY.entries())
      ctx.drawImage(
        canvas,
        0,
        Math.floor((canvas.height * y) / 2160),
        canvas.width,
        1,
        0,
        i * markerY.length + j,
        width,
        1,
      );

  return () => {
    const { data } = ctx.getImageData(0, 0, width, height);

    return Array.from(stages.keys(), (i) =>
      markerY.map((_, j) => {
        const start = width * (i * markerY.length + j);
        let green = 0;

        for (let x = 0; x < width; x++) {
          const p = (start + x) * 4;
          const g = data[p + 1]!;

          if (g > 170 && g > data[p]! + 115 && g > data[p + 2]! + 65) green++;
        }

        return green;
      }),
    );
  };
}

export async function panes(run: Run) {
  const { report, truth, probe } = run;

  const ranges = playWindows(
    { start: 1, end: 2.25 },
    markerY.map(() => 11),
    0,
  );

  const budget = Math.floor((48 * 1024 * 1024) / ranges.length);
  const all: Paint[] = [];
  let minimum = 1;
  let maximum = 0;

  for (const [index, plan] of rounds.entries()) {
    const round = index + 1;
    const stages: Stage[] = [];
    const label = `Comparison ${round}`;
    const laneOffsets = plan.offsets;

    if (laneOffsets !== undefined && laneOffsets.length !== ranges.length)
      throw new Error(
        `${label}: configured ${laneOffsets.length} offsets for ${ranges.length} panes`,
      );

    try {
      for (const [i, range] of ranges.entries()) {
        const offset = laneOffsets?.[i];

        if (laneOffsets !== undefined && offset === undefined)
          throw new Error(`${label}: pane ${i} has no configured offset`);

        const stage = mount(variant(run, markerY[i]!, offset), 352, budget);
        stages.push(stage);
        stage.update();
        stage.player.setLoop(range);
        stage.player.seek(range.start);
      }

      const offsets = stages.map((s) => s.strip.paints.length);
      const timing = await play(stages, round, plan.handoffs, run);
      const paints = stages.map((s, i) => s.strip.paints.slice(offsets[i]));
      const readMarkers = freezeMarkers(stages);

      timing.stop();
      const rows = readMarkers();
      const lanes: string[] = [];
      const rates: string[] = [];

      for (const [i, stage] of stages.entries()) {
        stage.strip.read();
        const offset = laneOffsets?.[i];

        const expected =
          laneOffsets === undefined ? truth : truth.slice(offset!, offset! + firstShotFrames);

        const events = paints[i]!;
        const shown = correctIndices(events, expected);
        const green = rows[i]!;
        const measured = coverage(run, label, i, events, expected, timing);
        minimum = Math.min(minimum, measured.fraction);
        maximum = Math.max(maximum, measured.max);
        rates.push(measured.detail);

        if (laneOffsets === undefined) all.push(...events);
        else
          verify(
            `${label} pane ${i} offset +${offset} (${budget} B each)`,
            events,
            expected,
            report,
          );

        lanes.push(
          `${i}: ${shown.size}, ${events.filter((p) => !p.ack).length}, ${mismatches(events, expected)}, ${measured.stale}, ${green.join("/")}`,
        );

        if (green.some((n, j) => (j === i ? n < 40 : n > 4)))
          report.errors.push(`${label} pane ${i}: missing or shared marker at y=${markerY[i]}`);

        if (shown.size < 15)
          report.errors.push(
            `${label} pane ${i}: only ${shown.size} distinct correct acknowledgements`,
          );
      }

      report.lines.push(
        `${label} pane: distinct correct ACK, unacked, stamp mismatches presented/ack/unack, off clock, green px at y=${markerY.join("/")} (384-wide): ${lanes.join("; ")}`,
        `${label} audible ${timing.audible} ms; distinct correct acknowledged/expected, ACK interval p50/p95/max ms, startup/tail ms, +/-200 ms pre/post ACK counts per switch or loop (chronological): ${rates.join("; ")}`,
      );
    } finally {
      for (const stage of stages) stage.dispose();
      await probe.released(label, "comparison");

      const summary = report.lines.findLast((line) =>
        line.startsWith(`${label} created/peak/live`),
      );

      const workers = /workers (\d+)\//.exec(summary ?? "")?.[1];
      const peak = /workers \d+\/(\d+)\//.exec(summary ?? "")?.[1];

      if (laneOffsets === undefined) {
        if (workers !== "1")
          report.errors.push(
            `${label}: ${workers ?? "unknown"} decoder workers created; same-source panes share one across audio handoffs`,
          );
      } else if (peak === undefined || Number(peak) > 2) {
        report.errors.push(`${label}: ${peak ?? "unknown"} concurrent playback workers exceeded 2`);
      }
    }
  }

  report.lines.push(
    `Comparison worst pane: min ${(minimum * 100).toFixed(2)}% of wall 30 fps acknowledged (>=90%: at most 5 of 54 nominal frames missed incl. cold starts, handoffs and loops), max ACK gap incl. startup/tail ${maximum.toFixed(2)} ms (<=4 frame intervals, ${(4 * frameMs).toFixed(2)} ms)`,
  );
  verify(`Comparison 3 rounds x ${ranges.length} panes (${budget} B each)`, all, truth, report);
}
