// Makes a long colour storyboard item for timing the planning canvas.
// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import { Console, Effect, Path, Schema } from "effect";

import { addFeedback, createItem, getItem, resolveFeedback, type Item } from "../src/core/items.ts";
import { type PlanVersion } from "../src/core/planning.ts";
import { readPlanning, writePlanning } from "../src/core/planningFile.ts";
import { identifyShots } from "../src/core/planningResult.ts";
import { Concept, type Shot } from "../src/core/storyboard.ts";
import { nowIso } from "../src/core/time.ts";
import { Workspace } from "../src/core/workspace.ts";

const USAGE = [
  'Usage: bun tools/long-storyboard.ts --workspace <dir> --source <item id> [--cuts 36] [--title "긴 컬러 콘티"]',
].join("\n");

const DEFAULT_CUTS = 36;

const DEFAULT_TITLE = "긴 컬러 콘티";

class ToolError extends Schema.TaggedError<ToolError>()("ToolError", {
  message: Schema.String,
}) {}

const fail = (message: string) => new ToolError({ message });

const wrapped = (cause: { readonly message: string }) => new ToolError({ message: cause.message });

const cutsSchema = Schema.decodeUnknownEffect(
  Schema.FiniteFromString.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(400),
  ),
);

interface Arguments {
  readonly workspace: string;
  readonly source: string;
  readonly cuts: number;
  readonly title: string;
}

const parseArgs = Effect.fn("longStoryboard.args")(function* (argv: ReadonlyArray<string>) {
  const known = new Set(["--workspace", "--source", "--cuts", "--title"]);
  const flags = new Map<string, string>();

  for (let index = 0; index < argv.length; index += 2) {
    const arg = argv[index] ?? "";
    const value = argv[index + 1];

    if (!known.has(arg)) return yield* fail(`${arg} is not an option\n${USAGE}`);

    if (value === undefined) return yield* fail(`${arg} needs a value\n${USAGE}`);

    flags.set(arg, value);
  }

  const workspace = flags.get("--workspace");
  const source = flags.get("--source");

  if (workspace === undefined || source === undefined) return yield* fail(USAGE);
  const rawCuts = flags.get("--cuts") ?? String(DEFAULT_CUTS);

  const cuts = yield* cutsSchema(rawCuts).pipe(
    Effect.mapError(() =>
      fail(`--cuts must be an integer from 1 to 400, got ${rawCuts}\n${USAGE}`),
    ),
  );

  const title = (flags.get("--title") ?? DEFAULT_TITLE).trim();

  if (title === "") return yield* fail("--title cannot be empty");

  return { workspace, source, cuts, title } satisfies Arguments;
});

const sourcePlan = Effect.fn("longStoryboard.sourcePlan")(function* (source: Item) {
  const book = yield* readPlanning(source).pipe(Effect.mapError(wrapped));
  const version = book.versions.find((entry) => entry.id === book.current);

  if (version === undefined)
    return yield* fail(`Item ${source.id} has no current planning version`);

  if (version.value.kind !== "board")
    return yield* fail(`Item ${source.id} has no current board version`);

  const unframed = version.value.plan.shots.filter((shot) => shot.frame === undefined).length;

  if (unframed > 0)
    return yield* fail(`Item ${source.id} has ${unframed} shots without a style frame`);

  return version.value.plan;
});

const cutShot = (shot: Shot, cut: number): Shot => {
  const suffix = (text: string) => `${text} (${cut})`;

  return {
    seconds: shot.seconds,
    sketch: shot.sketch,
    ...(shot.drawing !== undefined && { drawing: shot.drawing }),
    ...(shot.frame !== undefined && { frame: shot.frame }),
    visual: suffix(shot.visual),
    line: shot.line === "" ? "" : suffix(shot.line),
    purpose: suffix(shot.purpose),
  };
};

const frameSources = (shots: readonly Shot[]) => [
  ...new Set(shots.flatMap((shot) => shot.frame?.layers.map((layer) => layer.src) ?? [])),
];

const buildPlan = Effect.fn("longStoryboard.plan")(function* (
  source: Concept,
  versionId: string,
  cuts: number,
  title: string,
) {
  const first = source.shots[0];

  if (first === undefined) return yield* fail("The source storyboard has no shots");

  const shots = Array.from({ length: cuts }, (_, index) => {
    const base = source.shots[index % source.shots.length] ?? first;

    return cutShot(base, index + 1);
  });

  const identified = identifyShots({ title, why: source.why, shots }, versionId);

  return yield* Schema.decodeEffect(Concept)(identified).pipe(
    Effect.mapError((error) => fail(`Invalid storyboard: ${error.message}`)),
  );
});

const copyFrames = Effect.fn("longStoryboard.copyFrames")(function* (
  source: Item,
  item: Item,
  sources: readonly string[],
) {
  const ws = yield* Workspace;

  for (const src of sources) {
    const from = `${source.dir}/${src}`;
    const to = `${item.dir}/${src}`;

    if (!(yield* ws.exists(from).pipe(Effect.mapError(wrapped))))
      return yield* fail(`Missing frame file ${from}`);

    yield* ws.copy(from, to).pipe(Effect.mapError(wrapped));
  }
});

const run = Effect.fn("longStoryboard.run")(function* (args: Arguments) {
  const source = yield* getItem(args.source).pipe(Effect.mapError(wrapped));
  const plan = yield* sourcePlan(source);
  const sources = frameSources(plan.shots);
  const ws = yield* Workspace;

  for (const src of sources) {
    const from = `${source.dir}/${src}`;

    if (!(yield* ws.exists(from).pipe(Effect.mapError(wrapped))))
      return yield* fail(`Missing frame file ${from}`);
  }

  const item = yield* createItem({ title: args.title }).pipe(Effect.mapError(wrapped));

  yield* copyFrames(source, item, sources);

  const added = yield* addFeedback(item.id, {
    body: `/storyboard ${args.title} (generated)`,
    creative: { kind: "board" },
  }).pipe(Effect.mapError(wrapped));

  const feedbackId = added.feedback.id;
  const versionId = `${feedbackId}/0/result`;
  const finalPlan = yield* buildPlan(plan, versionId, args.cuts, args.title);

  const resolved = yield* resolveFeedback(item.id, feedbackId, "Generated storyboard").pipe(
    Effect.mapError(wrapped),
  );

  const book = yield* readPlanning(resolved).pipe(Effect.mapError(wrapped));

  const version: PlanVersion = {
    id: versionId,
    feedbackId,
    index: 0,
    at: yield* nowIso,
    value: { kind: "board", plan: finalPlan },
  };

  yield* writePlanning(resolved, {
    ...book,
    current: version.id,
    versions: [...book.versions, version],
    drafts: [],
  }).pipe(Effect.mapError(wrapped));

  const layers = finalPlan.shots.flatMap((shot) => shot.frame?.layers ?? []);

  yield* Console.log(`item ${item.id}`);
  yield* Console.log(`folder ${item.dir}`);
  yield* Console.log(`cuts ${finalPlan.shots.length}`);
  yield* Console.log(`frame layers ${layers.length}`);
  yield* Console.log(`files copied ${sources.length}`);
});

const execute = Effect.gen(function* () {
  const argv = Bun.argv.slice(2);

  if (argv.includes("--help") || argv.includes("-h")) {
    yield* Console.log(USAGE);

    return;
  }

  const args = yield* parseArgs(argv);
  const path = yield* Path.Path;

  yield* run(args).pipe(Effect.provide(Workspace.layer(path.resolve(args.workspace))));
});

const code = await Effect.runPromise(
  execute.pipe(
    Effect.as(0),
    Effect.catchTag("ToolError", (error) => Effect.as(Console.error(error.message), 1)),
    Effect.provide(BunServices.layer),
  ),
);

process.exit(code);
