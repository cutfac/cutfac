// @effect-diagnostics strictEffectProvide:off
import { join, resolve } from "node:path";

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Option, Ref, Schedule, Schema, Stdio, Stream } from "effect";

import { FrameRange, type Scene } from "../src/core/composition.ts";
import { RunTokenJson } from "../src/core/runOwnership.ts";
import { Feedback } from "../src/core/schema.ts";
import { Variant } from "../src/core/variantSchema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";
import {
  choice,
  clip,
  colors,
  Deliverable,
  editRequest,
  Evidence,
  exportRequest,
  id,
  type Measurement,
  output,
  publication,
  rangeOutput,
  recolor,
  region,
  Stage,
  still,
  unchanged,
} from "./webgpu-milestone5-fixture.ts";
import { cli, compose, Launch, Mcp, rejectRange, render } from "./webgpu-milestone5-mcp.ts";

const Config = Schema.fromJsonString(
  Schema.Struct({ mcpServers: Schema.Struct({ cutfac: Launch }) }),
);

const Message = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("user"),
    message: Schema.Struct({ content: Schema.String }),
  }),
);

const Open = Schema.Struct({
  feedback: Schema.Array(
    Schema.Struct({ item: Schema.String, absDir: Schema.String, feedback: Feedback }),
  ),
});

const Updated = Schema.Struct({
  updated: Schema.Struct({ revision: Schema.NonEmptyString, changes: Schema.Array(FrameRange) }),
});

const Saved = Schema.Struct({ variant: Variant, saved: Schema.Int, wanted: Schema.Int });

const Review = Schema.Struct({
  absDir: Schema.NonEmptyString,
  sheet: Schema.NonEmptyString,
  frames: Schema.Array(Schema.Struct({ file: Schema.NonEmptyString, t: Schema.Finite })),
  notes: Schema.Array(Schema.String),
});

const Verified = Schema.Struct({
  ok: Schema.Boolean,
  media: Schema.Array(
    Schema.Struct({
      file: Schema.String,
      ok: Schema.Boolean,
      checks: Schema.Array(Schema.Struct({ name: Schema.String, ok: Schema.Boolean })),
    }),
  ),
});

const stage = (label: typeof Stage.Type) =>
  Effect.flatMap(Workspace, (ws) => ws.writeText(".check/stage", label));

const review = Effect.fn("milestone5.review")(function* (
  file: string,
  times: readonly number[],
  name: string,
) {
  yield* stage("review media");
  const ws = yield* Workspace;
  const mcp = yield* Mcp;
  const result = yield* mcp.call("review_media", { id, file, times, transitions: [] }, Review);

  if (result.notes.length || result.frames.length !== times.length)
    return yield* failure("Incomplete MCP review");
  const dir = ws.rel(result.absDir);
  yield* ws.regularFile(`${dir}/${result.sheet}`);

  for (const [i, frame] of result.frames.entries()) {
    if (frame.t !== times[i]) return yield* failure("Expected clip-relative review times");
    yield* ws.copy(`${dir}/${frame.file}`, `.check/${name}-${i}.jpg`);
  }
});

const takes = Effect.fn("milestone5.takes")(function* (
  request: Feedback,
  dir: string,
  prompt: string,
  doc: Effect.Success<typeof compose>,
) {
  const ws = yield* Workspace;
  const mcp = yield* Mcp;
  const feedbackId = request.id;
  const selection = doc.selections.find((s) => s.feedbackId === feedbackId);
  const { context } = request;
  const initial = doc.composition.revision;
  const scene = doc.composition.film.scenes.find((s) => s.id === "shot-4");
  yield* stage("marked attachments");

  if (
    !scene ||
    !context?.clip ||
    !context.frame ||
    context.preparing ||
    context.warnings?.length ||
    !prompt.includes(context.clip) ||
    !prompt.includes(context.frame) ||
    context.beforeRevision !== initial ||
    context.revision !== initial ||
    request.variants?.wanted !== 3 ||
    selection?.revision !== initial ||
    selection.range.from !== clip.from ||
    selection.range.until !== clip.until ||
    selection.scenes.length !== 1 ||
    selection.scenes[0] !== scene.id ||
    selection.region?.at !== region.at ||
    !selection.layers?.some((layer) => layer.sceneId === scene.id && layer.layerId === "marker")
  )
    return yield* failure("Missing marked selection or attachments");
  yield* ws.copy(`${dir}/${context.clip}`, ".check/attachment.mp4");
  yield* ws.copy(`${dir}/${context.frame}`, ".check/marked.png");
  const before = yield* publication(dir);
  yield* stage("guard checks");
  yield* ws.writeText(".check/ready", "");
  yield* ws
    .exists(".check/proceed")
    .pipe(
      Effect.repeat({ until: Boolean, schedule: Schedule.spaced("75 millis") }),
      Effect.timeout("3 minutes"),
    );

  const patch = Effect.fnUntraced(function* (revision: string, shot: Scene) {
    yield* stage("patch");

    const { updated } = yield* mcp.call(
      "compose",
      {
        id,
        revision,
        patch: { feedbackId, range: selection.range, scenes: [shot] },
      },
      Updated,
    );

    const [change] = updated.changes;

    if (
      updated.revision === revision ||
      updated.changes.length !== 1 ||
      change?.from !== clip.from ||
      change.until !== clip.until
    )
      return yield* failure("Expected one edited interval");

    return updated.revision;
  });

  // Valid scene syntax, but the requested frame is beyond the actual source video.
  const broken = yield* patch(initial, { ...scene, video: { src: "clock.mp4", offset: 1000 } });
  yield* stage("failed range");
  yield* rejectRange(broken, still, "source-offset");

  if (yield* ws.exists(`${dir}/${rangeOutput(broken, still)}`))
    return yield* failure("Failed render left a clip");
  yield* unchanged(dir, before);

  const prior = yield* Ref.make(broken);
  const frame = yield* Ref.make(Option.none<Measurement>());

  const saved = yield* Effect.forEach(
    colors,
    Effect.fnUntraced(function* (take, index) {
      const revision = yield* patch(yield* Ref.get(prior), recolor(scene, take.color));
      yield* Ref.set(prior, revision);
      yield* stage("save variant");

      const receipt = yield* mcp.call(
        "save_variant",
        {
          item: id,
          feedbackId,
          label: take.label,
          revision,
        },
        Saved,
      );

      if (
        receipt.saved !== index + 1 ||
        receipt.wanted !== 3 ||
        receipt.variant.revision !== revision ||
        receipt.variant.base !== initial ||
        receipt.variant.label !== take.label ||
        receipt.variant.file.endsWith(".mp4")
      )
        return yield* failure("Incorrect live variant receipt");

      if (take === choice) {
        yield* stage("render frame");
        const picture = yield* render(dir, revision, still);
        yield* Ref.set(frame, Option.some(picture));
        yield* unchanged(dir, before);
        yield* review(picture.output, [0], "still");
      }

      yield* stage("render clip");
      const result = yield* render(dir, revision, clip);
      yield* unchanged(dir, before);
      yield* review(result.output, [0, 1.5, 2.9], take.label);

      return result;
    }),
  );

  const picture = yield* Ref.get(frame);

  if (Option.isNone(picture)) return yield* failure("Missing chosen frame");
  yield* ws.writeText(
    ".check/takes.json",
    yield* Schema.encodeEffect(Evidence)({
      frame: picture.value,
      takes: saved,
    }),
  );
});

const publish = Effect.fn("milestone5.publish")(function* (
  dir: string,
  doc: Effect.Success<typeof compose>,
) {
  const ws = yield* Workspace;
  const mcp = yield* Mcp;
  const { revision, film } = doc.composition;
  const marker = film.scenes[4]?.layers.find((layer) => layer.id === "marker");

  if (marker?.kind !== "box" || marker.color !== choice.color)
    return yield* failure("Expected the chosen take");
  yield* stage("publish");
  const result = yield* render(dir, revision, "publish");
  yield* stage("verify item");
  const verified = yield* mcp.call("verify_item", { id }, Verified);
  const master = verified.media.find((m) => m.file === output);

  if (
    !verified.ok ||
    !master?.ok ||
    !["frames", "latest edit"].every((name) => master.checks.some((c) => c.name === name && c.ok))
  )
    return yield* failure("MCP did not verify the live master");
  yield* review(result.output, [0, 13.5, 15.5], "master");
  yield* ws.writeText(".check/full.json", yield* Schema.encodeEffect(Deliverable)(result));
});

const respond = Effect.fn("milestone5.respond")(function* (
  requestId: string,
  run: string,
  prompt: string,
) {
  const ws = yield* Workspace;
  const mcp = yield* Mcp;
  yield* stage("read selection");
  const open = yield* mcp.call("list_open_feedback", {}, Open);
  const entry = open.feedback.find((f) => f.item === id && f.feedback.id === requestId);

  if (
    !entry ||
    entry.feedback.run?.id !== run ||
    entry.feedback.run.status !== "running" ||
    entry.feedback.run.owned !== true ||
    !prompt.includes(entry.feedback.body)
  )
    return yield* failure("Expected this live board request");
  yield* stage("desktop authorization");
  const doc = yield* compose;

  if (
    !doc.desktopRender ||
    doc.composition.published ||
    doc.composition.revision !== entry.feedback.context?.revision
  )
    return yield* failure("Expected an authorized, unpublished GPU composition");
  const dir = ws.rel(entry.absDir);

  if (entry.feedback.body === editRequest) yield* takes(entry.feedback, dir, prompt, doc);
  else if (entry.feedback.body === exportRequest) yield* publish(dir, doc);
  else return yield* failure("Unexpected fixture request");
  yield* stage("resolve");
  yield* mcp.call(
    "resolve_feedback",
    {
      item: id,
      feedbackId: requestId,
      resolution: "Completed the requested verification.",
    },
    Schema.Struct({ ok: Schema.Literal(true) }),
  );
});

const agent = Effect.gen(function* () {
  const [base, mode, ...args] = Bun.argv.slice(2);

  if (
    !base ||
    (mode !== "dev" && mode !== "compiled") ||
    process.cwd() !== join(base, "workspace") ||
    process.env.PATH !== join(base, "fixture-bin") ||
    process.env.HOME !== join(base, "profile") ||
    !args.includes("--strict-mcp-config") ||
    !args.includes("--mcp-config")
  )
    return yield* failure("Not an isolated board launch");

  const config = yield* Schema.decodeUnknownEffect(Config)(args[args.indexOf("--mcp-config") + 1], {
    onExcessProperty: "error",
  });

  const launch = config.mcpServers.cutfac;
  const token = yield* Schema.decodeUnknownEffect(RunTokenJson)(launch.args.at(-1));
  const source = mode === "dev" ? resolve(import.meta.dir, "..") : "";

  if (token.item !== id || !Schema.toEquivalence(Launch)(launch, cli(base, source, token)))
    return yield* failure("Refusing unexpected MCP launch");

  const stdio = yield* Stdio.Stdio;
  const line = yield* stdio.stdin.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead);

  if (Option.isNone(line)) return yield* failure("Missing request");
  const { message } = yield* Schema.decodeEffect(Message)(line.value);
  yield* stage("MCP connection").pipe(
    Effect.andThen(
      respond(token.request, token.run, message.content).pipe(
        Effect.provide(Mcp.layer(base, launch)),
      ),
    ),
    Effect.provide(Workspace.layer(join(base, "workspace"))),
  );
  yield* Console.log(JSON.stringify({ type: "result", subtype: "success", result: "Verified." }));
});

BunRuntime.runMain(agent.pipe(Effect.timeout("12 minutes"), Effect.provide(BunServices.layer)), {
  disableErrorReporting: true,
});
