// Benchmarks real composition exports across canvas formats.
// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import { Clock, Console, Effect, FileSystem, Option, Path, Ref, Schema } from "effect";

import { defineScene, defineVideo, type Composition, type Scene } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { frameAt, type FrameRate } from "../src/core/compositionTime.ts";
import { createItem, getItem, type Item } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { initWorkspace } from "../src/core/workspaceRoot.ts";
import { analyzeOutput, generateSyncSource, type SyncAnalysis } from "./composition-sync.ts";

const USAGE =
  "Usage: bun tools/composition-formats.ts <new empty folder> [--case <name>]... [--out results.csv]";

const HEADER =
  "case,width,height,fps,seconds,frames,op,ms,encoded,reused,mixed,peakRssMiB,avPairs,avMissing,maxAvMs,maxAvFrames,framesOk";

class FormatError extends Schema.TaggedError<FormatError>()("FormatError", {
  message: Schema.String,
}) {}

interface FormatCase {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly fps: FrameRate;
  readonly seconds: number;
}

const CASES: ReadonlyArray<FormatCase> = [
  { name: "1080p60", width: 1920, height: 1080, fps: { num: 60, den: 1 }, seconds: 60 },
  { name: "4k30", width: 3840, height: 2160, fps: { num: 30, den: 1 }, seconds: 30 },
  { name: "2997", width: 1080, height: 1920, fps: { num: 30000, den: 1001 }, seconds: 60 },
  { name: "long", width: 1080, height: 1920, fps: { num: 30, den: 1 }, seconds: 600 },
  { name: "1080p30", width: 1080, height: 1920, fps: { num: 30, den: 1 }, seconds: 30 },
];

interface Arguments {
  readonly folder: string;
  readonly cases: ReadonlyArray<FormatCase>;
  readonly out: string | undefined;
}

const parseArgs = Effect.fn("formats.args")(function* (argv: ReadonlyArray<string>) {
  const positional: string[] = [];
  const names: string[] = [];
  let out: string | undefined;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";

    if (arg === "--case" || arg === "--out") {
      const value = argv[index + 1];

      if (value === undefined) return yield* new FormatError({ message: `${arg} needs a value` });

      if (arg === "--out") out = value;
      else names.push(value);
      index++;
    } else if (arg.startsWith("--")) {
      return yield* new FormatError({ message: `Unknown option ${arg}\n${USAGE}` });
    } else positional.push(arg);
  }

  const [folder, ...rest] = positional;

  if (folder === undefined || rest.length > 0)
    return yield* new FormatError({ message: `Missing or extra arguments\n${USAGE}` });

  if (names.length === 0) return { folder, cases: CASES, out } satisfies Arguments;
  const chosen: FormatCase[] = [];

  for (const name of names) {
    const found = CASES.find((item) => item.name === name);

    if (found === undefined) {
      const options = CASES.map((item) => item.name).join(", ");

      return yield* new FormatError({ message: `Unknown case ${name}. Choose ${options}` });
    }

    if (!chosen.includes(found)) chosen.push(found);
  }

  return { folder, cases: chosen, out } satisfies Arguments;
});

function makeFilm(spec: FormatCase, src: string): Composition {
  const { fps, width, height } = spec;
  const total = Number(frameAt(fps, spec.seconds));
  const scenes: Scene[] = [];
  let start = 0;
  let index = 0;

  while (start < total) {
    const end = Math.min(total, Number(frameAt(fps, (index + 1) * 10)));
    const frames = end - start;
    const size = Math.max(12, Math.round(width / 48));

    scenes.push(
      defineScene({
        id: `scene-${String(index + 1).padStart(2, "0")}`,
        frames,
        background: "#000000",
        video: { src, offset: start, volume: 1 },
        layers: [
          {
            id: "tag",
            kind: "text",
            text: `S${index + 1}`,
            size,
            x: Math.round(width / 2),
            y: Math.round(height - height / 12),
            color: "#ffffff",
          },
        ],
      }),
    );
    start = end;
    index++;
  }

  return defineVideo({
    version: 1,
    width,
    height,
    fps,
    output: `Formats-${spec.name}.mp4`,
    scenes,
  });
}

function audioEdit(base: Composition): Composition {
  const [first] = base.scenes;

  if (first === undefined || first.video === undefined) return base;
  const video = { ...first.video, volume: 0.6 };

  return { ...base, scenes: [{ ...first, video }, ...base.scenes.slice(1)] };
}

function captionEdit(base: Composition): Composition {
  const [first] = base.scenes;

  if (first === undefined) return base;

  return {
    ...base,
    scenes: [
      {
        ...first,
        layers: first.layers.map((layer) =>
          layer.id === "tag" && layer.kind === "text"
            ? { ...layer, text: `${layer.text} edited` }
            : layer,
        ),
      },
      ...base.scenes.slice(1),
    ],
  };
}

const sampleRss = Effect.fnUntraced(function* () {
  const out = yield* runChecked("ps", ["-A", "-o", "pid=,ppid=,rss="]);
  const children = new Map<number, number[]>();
  const rssOf = new Map<number, number>();

  for (const line of out.split("\n")) {
    const parts = line.trim().split(/\s+/);

    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const rss = Number(parts[2]);

    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(rss)) continue;
    rssOf.set(pid, rss);
    const list = children.get(ppid);

    if (list === undefined) children.set(ppid, [pid]);
    else list.push(pid);
  }

  let total = 0;
  const seen = new Set<number>();
  const stack = [process.pid];

  while (stack.length > 0) {
    const pid = stack.pop();

    if (pid === undefined || seen.has(pid)) continue;
    seen.add(pid);
    total += rssOf.get(pid) ?? 0;

    for (const child of children.get(pid) ?? []) stack.push(child);
  }

  return total / 1024;
});

const measureExport = Effect.fnUntraced(function* (item: Item, revision: string) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const peak = yield* Ref.make(0);

      const sample = Effect.gen(function* () {
        const rss = yield* sampleRss();
        yield* Ref.update(peak, (max) => Math.max(max, rss));
      });

      yield* sample;
      yield* Effect.forever(Effect.sleep("200 millis").pipe(Effect.andThen(sample))).pipe(
        Effect.forkScoped,
      );

      const started = yield* Clock.currentTimeMillis;
      const plan = yield* exportPlan(item, revision);
      const result = yield* exportComposition(item, plan, () => Effect.void);
      const ms = (yield* Clock.currentTimeMillis) - started;

      yield* sample;

      return { result, ms, peakRssMiB: yield* Ref.get(peak) };
    }),
  );
});

interface Measured {
  readonly result: {
    readonly encoded: number;
    readonly reused: number;
    readonly mixed: boolean;
    readonly output: string;
  };
  readonly ms: number;
  readonly peakRssMiB: number;
}

function rowFor(
  spec: FormatCase,
  frames: number,
  op: string,
  measured: Measured,
  analysis?: SyncAnalysis,
) {
  return [
    spec.name,
    String(spec.width),
    String(spec.height),
    String(Math.round((spec.fps.num / spec.fps.den) * 1000) / 1000),
    String(spec.seconds),
    String(frames),
    op,
    String(Math.round(measured.ms)),
    String(measured.result.encoded),
    String(measured.result.reused),
    String(measured.result.mixed),
    measured.peakRssMiB.toFixed(1),
    analysis === undefined ? "" : String(analysis.pairs),
    analysis === undefined ? "" : String(analysis.avMissing),
    analysis === undefined ? "" : analysis.maxAvMs.toFixed(3),
    analysis === undefined ? "" : analysis.maxAvFrames.toFixed(3),
    analysis === undefined ? "" : String(analysis.framesOk),
  ].join(",");
}

const runCase = Effect.fn("formats.case")(function* (spec: FormatCase) {
  const ws = yield* Workspace;
  const frames = Number(frameAt(spec.fps, spec.seconds));
  const item = yield* createItem({ title: `Formats ${spec.name}` });
  const src = "sync.mp4";

  yield* generateSyncSource(yield* ws.abs(`${item.dir}/${src}`), {
    width: spec.width,
    height: spec.height,
    fps: spec.fps,
    seconds: spec.seconds,
    frames,
  });

  const base = makeFilm(spec, src);
  const rows: string[] = [];

  const render = Effect.fnUntraced(function* (op: string, film: Composition) {
    const current = yield* getItem(item.id);
    const before = yield* liveComposition(current);

    const revision = yield* saveFilm(
      current,
      film,
      Option.getOrUndefined(Option.map(before, (doc) => doc.revision)),
    );

    const measured = yield* measureExport(current, revision);

    return { op, measured };
  });

  const record = Effect.fnUntraced(function* (
    op: string,
    measured: Measured,
    withAnalysis: boolean,
  ) {
    let analysis: SyncAnalysis | undefined;

    if (withAnalysis) {
      const output = yield* ws.abs(measured.result.output);
      analysis = yield* analyzeOutput(output, item.dir, spec.fps, frames);
    }

    const row = rowFor(spec, frames, op, measured, analysis);

    rows.push(row);
    yield* Console.log(row);
  });

  const cold = yield* render("cold", base);
  yield* record(cold.op, cold.measured, true);

  const unchanged = yield* render("unchanged", base);
  yield* record(unchanged.op, unchanged.measured, false);

  const audio = yield* render("audio", audioEdit(base));
  yield* record(audio.op, audio.measured, true);

  const caption = yield* render("caption", captionEdit(base));
  yield* record(caption.op, caption.measured, false);

  return rows;
});

const execute = Effect.gen(function* () {
  const args = yield* parseArgs(Bun.argv.slice(2));
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(args.folder);

  if (yield* fs.exists(root)) {
    const info = yield* fs.stat(root);

    if (info.type !== "Directory")
      return yield* new FormatError({ message: `${root} is not a folder.` });
    const entries = yield* fs.readDirectory(root);

    if (entries.length > 0)
      return yield* new FormatError({
        message: `Choose a new empty folder; ${root} is not empty.`,
      });
  }

  if (!(yield* initWorkspace(root, { name: "Cutfac • Composition formats" })))
    return yield* new FormatError({ message: `Could not start a new workspace in ${root}.` });

  const outputPath = args.out === undefined ? undefined : path.resolve(args.out);
  const lines = [HEADER];

  if (outputPath !== undefined) {
    yield* fs.makeDirectory(path.dirname(outputPath), { recursive: true }).pipe(Effect.ignore);
    yield* fs.writeFileString(outputPath, `${HEADER}\n`);
  }

  yield* Console.log(HEADER);

  yield* Effect.gen(function* () {
    for (const spec of args.cases) {
      const rows = yield* runCase(spec);

      for (const row of rows) {
        lines.push(row);

        if (outputPath !== undefined)
          yield* fs.writeFileString(outputPath, `${lines.join("\n")}\n`);
      }
    }
  }).pipe(Effect.provide(Workspace.layer(root)));
});

const code = await Effect.runPromise(
  execute.pipe(
    Effect.as(0),
    Effect.catchTag("FormatError", (error) => Effect.as(Console.error(error.message), 1)),
    Effect.provide(BunServices.layer),
  ),
);

process.exit(code);
