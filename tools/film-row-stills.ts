// Benchmarks film-row still capture on the render path and the published-video seek path.
// --scenes adds an item and cold runs clear .cutfac/segments, so only run on a scratch workspace.
// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import {
  Clock,
  Console,
  Effect,
  FileSystem,
  Match,
  Option,
  Path,
  Predicate,
  Ref,
  Schema,
} from "effect";
import { ChildProcessSpawner } from "effect/process";

import {
  sources,
  timeline,
  type Composition,
  type LiveComposition,
} from "../src/core/composition.ts";
import { CACHE } from "../src/core/compositionScheduler.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { newUuid } from "../src/core/crypto.ts";
import { sceneStills, type SceneStill, type StillTarget } from "../src/core/filmRowStills.ts";
import { createItem, getItem, type Item } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";

const USAGE = [
  "Usage: bun tools/film-row-stills.ts <workspace> <item id> [--scenes N] [--out dir]",
  "--scenes adds a synthetic item to the workspace; cold runs clear <workspace>/.cutfac/segments.",
  "Run it on a scratch copy, not a real workspace.",
].join("\n");

const HEADER = "case,scenes,run,ms,ffmpeg,ffprobe";

class ToolError extends Schema.TaggedError<ToolError>()("ToolError", {
  message: Schema.String,
}) {}

interface Arguments {
  readonly workspace: string;
  readonly itemId: string;
  readonly scenes: number | undefined;
  readonly out: string | undefined;
}

interface Counts {
  readonly ffmpeg: number;
  readonly ffprobe: number;
}

interface Row {
  readonly name: string;
  readonly scenes: number;
  readonly run: "cold" | "warm";
  readonly ms: number;
  readonly ffmpeg: number;
  readonly ffprobe: number;
}

const parseArgs = Effect.fn("stills.args")(function* (argv: ReadonlyArray<string>) {
  const positional: string[] = [];
  let scenes: number | undefined;
  let out: string | undefined;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";

    if (arg === "--scenes" || arg === "--out") {
      const value = argv[index + 1];

      if (value === undefined) return yield* new ToolError({ message: `${arg} needs a value` });

      if (arg === "--scenes") {
        const count = Number(value);

        if (!Number.isInteger(count) || count < 1 || count > 256)
          return yield* new ToolError({ message: "--scenes must be an integer from 1 to 256" });
        scenes = count;
      } else {
        out = value;
      }

      index++;
    } else if (arg.startsWith("--")) {
      return yield* new ToolError({ message: `Unknown option ${arg}\n${USAGE}` });
    } else {
      positional.push(arg);
    }
  }

  const [workspace, itemId, ...rest] = positional;

  if (workspace === undefined || itemId === undefined || rest.length > 0)
    return yield* new ToolError({ message: `Missing or extra arguments\n${USAGE}` });

  return { workspace, itemId, scenes, out } satisfies Arguments;
});

const rowLine = (row: Row) =>
  [row.name, row.scenes, row.run, row.ms, row.ffmpeg, row.ffprobe].join(",");

const middleTargets = (film: Composition): StillTarget[] =>
  timeline(film).map((shot) => ({
    frame: shot.from + Math.floor(shot.scene.frames / 2),
  }));

const saveStills = Effect.fnUntraced(function* (
  folder: string,
  prefix: string,
  item: Item,
  stills: ReadonlyArray<SceneStill>,
) {
  const ws = yield* Workspace;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  for (const [index, still] of stills.entries()) {
    const bytes = yield* ws.peekBytes(yield* ws.abs(`${item.dir}/${still.src}`), 16 * 1024 * 1024);
    yield* fs.writeFile(path.join(folder, `${prefix}-${index}.jpg`), bytes);
  }
});

const makeSynthetic = Effect.fnUntraced(function* (
  source: Item,
  doc: LiveComposition,
  count: number,
) {
  const ws = yield* Workspace;
  const item = yield* createItem({ title: `Film row stills ${count}` });

  for (const src of sources(doc.film)) yield* ws.copy(`${source.dir}/${src}`, `${item.dir}/${src}`);

  const ids = yield* Effect.forEach(
    Array.from({ length: count }, (_, index) => index),
    () => newUuid,
  );

  const film: Composition = {
    ...doc.film,
    scenes: ids.map((id, index) => ({
      ...doc.film.scenes[index % doc.film.scenes.length]!,
      id,
    })),
  };

  yield* saveFilm(item, film, undefined);
  const live = yield* liveComposition(item);

  if (Option.isNone(live))
    return yield* new ToolError({ message: "Could not read the synthetic film." });

  return { item, doc: live.value };
});

const measure = Effect.fnUntraced(function* (
  name: string,
  item: Item,
  doc: LiveComposition,
  targets: ReadonlyArray<StillTarget>,
  folder: string | undefined,
  counts: Ref.Ref<Counts>,
) {
  const ws = yield* Workspace;

  for (const run of ["cold", "warm"] as const) {
    if (run === "cold") yield* Effect.ignore(ws.remove(CACHE));
    const started = yield* Clock.currentTimeMillis;
    const before = yield* Ref.get(counts);
    const stills = yield* sceneStills(item, doc, targets);
    const ms = (yield* Clock.currentTimeMillis) - started;
    const after = yield* Ref.get(counts);

    yield* Console.log(
      rowLine({
        name,
        scenes: targets.length,
        run,
        ms,
        ffmpeg: after.ffmpeg - before.ffmpeg,
        ffprobe: after.ffprobe - before.ffprobe,
      }),
    );

    if (folder !== undefined) yield* saveStills(folder, `${name}-${run}`, item, stills);
  }
});

const run = Effect.fn("stills.run")(function* (args: Arguments, counts: Ref.Ref<Counts>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const item = yield* getItem(args.itemId);
  const live = yield* liveComposition(item);

  if (Option.isNone(live))
    return yield* new ToolError({ message: `${args.itemId} has no saved composition.` });

  const doc = live.value;
  const targets = middleTargets(doc.film);
  const folder = args.out === undefined ? undefined : path.resolve(args.out);

  if (folder !== undefined) yield* fs.makeDirectory(folder, { recursive: true });

  yield* Console.log(HEADER);

  yield* measure("render", item, { ...doc, published: false }, targets, folder, counts);

  if (doc.published && (doc.sinceExport?.length ?? 0) === 0)
    yield* measure("seek", item, doc, targets, folder, counts);
  else yield* Console.log(`seek,${targets.length},skipped,0,0,0`);

  if (args.scenes !== undefined) {
    const synthetic = yield* makeSynthetic(item, doc, args.scenes);
    yield* measure(
      "synthetic",
      synthetic.item,
      { ...synthetic.doc, published: false },
      middleTargets(synthetic.doc.film),
      folder,
      counts,
    );
  }
});

const execute = Effect.gen(function* () {
  const args = yield* parseArgs(Bun.argv.slice(2));
  const path = yield* Path.Path;
  const root = path.resolve(args.workspace);
  const counts = yield* Ref.make<Counts>({ ffmpeg: 0, ffprobe: 0 });
  const base = yield* ChildProcessSpawner.ChildProcessSpawner;

  const spawner = ChildProcessSpawner.make((command) => {
    const bump = Predicate.isTagged(command, "StandardCommand")
      ? Match.value(command.command).pipe(
          Match.when("ffmpeg", () =>
            Ref.update(counts, (value) => ({ ...value, ffmpeg: value.ffmpeg + 1 })),
          ),
          Match.when("ffprobe", () =>
            Ref.update(counts, (value) => ({ ...value, ffprobe: value.ffprobe + 1 })),
          ),
          Match.orElse(() => Effect.void),
        )
      : Effect.void;

    return Effect.andThen(bump, base.spawn(command));
  });

  yield* run(args, counts).pipe(
    Effect.provide(Workspace.layer(root)),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );
});

const code = await Effect.runPromise(
  execute.pipe(
    Effect.as(0),
    Effect.catchTag("ToolError", (error) => Effect.as(Console.error(error.message), 1)),
    Effect.provide(BunServices.layer),
  ),
);

process.exit(code);
