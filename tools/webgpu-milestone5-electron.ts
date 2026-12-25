// @effect-diagnostics strictEffectProvide:off
import { dirname, join } from "node:path";

import { Clock, Effect, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { LiveComposition, usesGpuFeatures, type Composition } from "../src/core/composition.ts";
import { Snapshot } from "../src/core/compositionSnapshot.ts";
import { HistoryDoc } from "../src/core/historySchema.ts";
import type { RunToken } from "../src/core/runOwnership.ts";
import { Feedback } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";
import { Adapter, report, runDesktop, watchRenderer } from "./webgpu-desktop-electron.ts";
import { finish, live, postBoard, receipt, startExport } from "./webgpu-desktop-render.ts";
import {
  choice,
  clip,
  colors,
  Deliverable,
  draft,
  editRequest,
  Evidence,
  exportRequest,
  id,
  type Measurement,
  output,
  publication,
  rangeOutput,
  region,
  sameFilm,
  Stage,
  still,
  unchanged,
} from "./webgpu-milestone5-fixture.ts";
import { cli, compose, Mcp, rejectRange, render } from "./webgpu-milestone5-mcp.ts";

declare const CUTFAC_GPU_SOURCE_ROOT: string;

const Board = Schema.Struct({
  running: Schema.Boolean,
  dir: Schema.NonEmptyString,
  doc: Schema.Struct({ feedback: Schema.Array(Feedback) }),
  history: HistoryDoc,
});

const Trust = Schema.Struct({ needed: Schema.Boolean, fingerprint: Schema.NonEmptyString });

const Sent = Schema.Struct({ feedbackId: Schema.NonEmptyString, sent: Schema.Literal("claude") });

const poll = Schedule.spaced("125 millis");

const read = <A>(
  url: string,
  route: string,
  schema: Schema.Decoder<A>,
  query: Readonly<Record<string, string>> = {},
) =>
  HttpClient.get(`${url}api/${route}`, { urlParams: query }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
    Effect.mapError(() => failure(`GET ${route} failed`)),
  );

const post = <A>(url: string, route: string, body: Schema.JsonObject, schema: Schema.Decoder<A>) =>
  HttpClientRequest.post(`${url}api/${route}`).pipe(
    HttpClientRequest.setUrlParam("id", id),
    HttpClientRequest.bodyJsonUnsafe(body),
    HttpClient.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
    Effect.mapError(() => failure(`POST ${route} failed`)),
  );

const trust = Effect.fn("milestone5.trust")(function* (url: string) {
  const { needed, fingerprint } = yield* read(url, "trust", Trust);

  if (!needed) return yield* failure("Expected explicit trust for the isolated workspace");
  const granted = yield* post(url, "trust", { fingerprint }, Trust);

  if (granted.needed || granted.fingerprint !== fingerprint)
    return yield* failure("Board trust was not granted for the fixture");
});

const adapter = Effect.fn("milestone5.adapter")(function* (
  renderer: Effect.Success<ReturnType<typeof watchRenderer>>,
) {
  const window = yield* renderer.first;
  yield* Effect.tryPromise({
    try: () =>
      window.webContents.executeJavaScript(`(async () => {
      if (typeof require !== "undefined" || typeof process !== "undefined") return null;
      const gpu = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      const { vendor, architecture, isFallbackAdapter } = gpu.info;
      return { vendor, architecture, isFallbackAdapter: isFallbackAdapter ?? false };
    })()`),
    catch: () => failure("Could not inspect the GPU adapter"),
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Adapter)),
    Effect.mapError(() => failure("Expected isolated, non-fallback Metal")),
  );
  yield* report("Production GPU page: hidden, isolated Metal, no Node globals");
});

const awaitAgent = Effect.fn("milestone5.awaitAgent")(function* (
  url: string,
  request: string,
  until: "ready" | "done",
) {
  const ws = yield* Workspace;

  const progress = Effect.gen(function* () {
    const board = yield* read(url, "item", Board, { id });
    const feedback = board.doc.feedback.find((f) => f.id === request);

    if (!feedback) return yield* failure("Board request disappeared");
    const run = feedback.run;

    if (run?.status === "failed" || run?.status === "stopped") {
      const label = yield* ws.readText(".check/stage").pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Stage)),
        Effect.orElseSucceed(() => "fixture startup"),
      );

      return yield* failure(`Controlled agent failed at ${label}`);
    }

    const done = run?.status === "done" && !board.running;

    if (done && (until === "ready" || feedback.status !== "resolved"))
      return yield* failure("Run finished without completing the fixture request");

    const ready =
      board.running && run?.status === "running" && run.owned && (yield* ws.exists(".check/ready"));

    return { board, feedback, complete: until === "ready" ? ready : done };
  });

  return yield* progress.pipe(
    Effect.repeat({ until: (s) => s.complete === true, schedule: poll }),
    Effect.timeoutOrElse({
      duration: until === "ready" ? "3 minutes" : "9 minutes",
      orElse: () => Effect.fail(failure("Board did not reach the expected agent state")),
    }),
  );
});

const guard = Effect.fn("milestone5.guard")(function* (
  url: string,
  revision: string,
  token: RunToken,
) {
  const ws = yield* Workspace;

  for (const route of ["export", "download"]) {
    const response = yield* HttpClientRequest.post(`${url}api/item/composition/${route}`).pipe(
      HttpClientRequest.setUrlParam("id", id),
      HttpClientRequest.bodyJsonUnsafe({ revision, focus: still.from }),
      HttpClient.execute,
    );

    const body = yield* HttpClientResponse.schemaBodyJson(Schema.Struct({ error: Schema.String }))(
      response,
    );

    if (response.status !== 409 || !/current edit/i.test(body.error))
      return yield* failure(`Board ${route} was not blocked by the active edit`);
  }

  const base = dirname(ws.root);

  for (const identity of [undefined, token]) {
    yield* Effect.gen(function* () {
      const doc = yield* compose;

      if (doc.composition.revision !== revision || doc.desktopRender === true)
        return yield* failure("Unrelated client has desktop render access during the run");

      const result = yield* rejectRange(
        revision,
        still,
        identity ? "desktop-authorization" : "active-owner",
      );

      yield* report(`MCP ${identity ? "non-descendant" : "terminal"} denial: ${result}`);
    }).pipe(Effect.provide(Mcp.layer(base, cli(base, CUTFAC_GPU_SOURCE_ROOT, identity))));
  }

  const board = yield* read(url, "item", Board, { id });
  const active = board.doc.feedback.find((f) => f.id === token.request)?.run;

  if (
    !board.running ||
    active?.status !== "running" ||
    active.id !== token.run ||
    (yield* ws.exists(`${board.dir}/${rangeOutput(revision, still)}`))
  )
    return yield* failure("Guard checks did not cover one uninterrupted live run");
  yield* report(
    "Live run: board export/download, terminal and unrelated process with copied run IDs all denied",
  );
  yield* ws.writeText(".check/proceed", "");
});

const metrics = (label: string, result: Measurement) =>
  report(
    `${label}: MCP render ${result.elapsed} ms, encoded ${result.encoded}, reused ${result.reused}, mixed ${result.mixed}; digest verified`,
  );

const compareAndPick = Effect.fn("milestone5.compareAndPick")(function* (
  url: string,
  feedback: Feedback,
  original: Composition,
  revision: string,
) {
  const ws = yield* Workspace;

  const { frame, takes } = yield* ws
    .readText(".check/takes.json")
    .pipe(Effect.flatMap(Schema.decodeEffect(Evidence)));

  const saved = feedback.variants?.saved ?? [];
  const baseline = yield* live(url, id);

  if (
    saved.length !== 3 ||
    takes.length !== 3 ||
    new Set(takes.map((v) => v.digest)).size !== 3 ||
    baseline.published ||
    baseline.revision !== revision ||
    feedback.variants?.picked !== undefined
  )
    return yield* failure("Expected three different clips and the original draft while comparing");

  for (const [i, take] of colors.entries()) {
    const version = saved.find((v) => v.label === take.label);
    const result = takes[i];

    if (
      !version?.revision ||
      !result ||
      version.revision !== result.revision ||
      version.base !== revision ||
      result.encoded !== clip.until - clip.from
    )
      return yield* failure("Board comparison does not match the rendered take");

    const stored = yield* read(url, "item/composition", LiveComposition, {
      id,
      revision: version.revision,
    });

    if (stored.revision !== version.revision || !sameFilm(stored.film, draft(original, take.color)))
      return yield* failure("A saved variant lost its edit or changed unselected content");
    yield* metrics(`Take ${i + 1}`, result);
  }

  const selected = saved.find((v) => v.label === choice.label);

  if (!selected?.revision || frame.revision !== selected.revision || frame.encoded !== 1)
    return yield* failure("Expected one independently rendered frame for the chosen take");
  yield* metrics("Marked frame", frame);

  const picked = yield* post(
    url,
    "item/edit/pick",
    {
      feedbackId: feedback.id,
      variantId: selected.id,
      file: selected.file,
      revision: selected.revision,
    },
    Board,
  );

  const decision = picked.doc.feedback.find((f) => f.id === feedback.id);
  const { versions, heads } = picked.history;
  const head = versions.find((v) => v.id === heads[output]?.version);
  const current = yield* live(url, id);

  if (
    decision?.decision !== "approved" ||
    decision.variants?.picked !== choice.label ||
    head?.feedbackId !== feedback.id ||
    head.variant !== choice.label ||
    head.revision !== selected.revision ||
    current.published ||
    current.revision !== selected.revision ||
    !sameFilm(current.film, draft(original, choice.color))
  )
    return yield* failure("Pick did not make the chosen saved revision the live history head");
  yield* report(
    "Three saved revisions reopened and compared; middle take selected and recorded in history",
  );

  return current;
});

const run = Effect.fn("milestone5.run")(function* (url: string) {
  const ws = yield* Workspace;
  const base = dirname(ws.root);

  if (process.env.PATH !== join(base, "fixture-bin") || process.env.HOME !== join(base, "profile"))
    return yield* failure("Refusing to launch an agent outside the isolated fixture");
  const renderer = yield* watchRenderer(url);
  yield* trust(url);
  const original = yield* live(url, id);
  const { dir } = yield* read(url, "item", Board, { id });

  if (original.published || !usesGpuFeatures(original.film) || original.film.output !== output)
    return yield* failure("Expected a cold GPU fixture");
  const start = yield* startExport(url, id, original.revision, still.from);
  yield* receipt("Previous master", start, id, original.revision, output);
  yield* Effect.all([adapter(renderer), finish("Previous master", start, 900, "4 minutes")], {
    concurrency: 2,
  });

  if (!(yield* live(url, id)).published) return yield* failure("Previous master not published");
  const before = yield* publication(dir);

  const marked = yield* postBoard(
    url,
    id,
    "composition",
    {
      film: draft(original.film),
      revision: original.revision,
    },
    LiveComposition,
  );

  if (
    marked.published ||
    marked.revision === original.revision ||
    !sameFilm(marked.film, draft(original.film))
  )
    return yield* failure("Expected a new unpublished marked revision");
  const uploads = (yield* renderer.snapshot).uploads;
  const began = yield* Clock.currentTimeMillis;

  const sent = yield* post(
    url,
    "item/edit",
    {
      agent: "claude",
      media: output,
      revision: marked.revision,
      body: editRequest,
      timecode: 12.012,
      end: 15.015,
      region,
      variants: 3,
    },
    Sent,
  );

  const active = yield* awaitAgent(url, sent.feedbackId, "ready");
  const agent = active.feedback.run?.id;

  if (!agent || (yield* renderer.snapshot).uploads <= uploads)
    return yield* failure("Expected hidden GPU rendering for the marked attachments");
  yield* report(
    `Unpublished selection 12.012–15.015 s: agent received frame and clip in ${(yield* Clock.currentTimeMillis) - began} ms`,
  );
  yield* guard(url, marked.revision, { item: id, request: sent.feedbackId, run: agent });
  const finished = yield* awaitAgent(url, sent.feedbackId, "done");
  yield* unchanged(dir, before);
  const chosen = yield* compareAndPick(url, finished.feedback, original.film, marked.revision);
  yield* unchanged(dir, before);
  yield* report(
    "Failed source render and all range reviews preserved prior master bytes, mtime and snapshot",
  );

  yield* ws.remove(".check/stage");

  const requested = yield* post(
    url,
    "item/edit",
    {
      agent: "claude",
      media: output,
      revision: chosen.revision,
      body: exportRequest,
    },
    Sent,
  );

  yield* awaitAgent(url, requested.feedbackId, "done");

  const full = yield* ws
    .readText(".check/full.json")
    .pipe(Effect.flatMap(Schema.decodeEffect(Deliverable)));

  const after = yield* publication(dir);
  const current = yield* live(url, id);

  const latest = yield* ws
    .readText(`${dir}/history/compositions/latest.json`)
    .pipe(Effect.flatMap(Schema.decodeEffect(Snapshot)));

  if (
    !current.published ||
    current.revision !== chosen.revision ||
    full.revision !== chosen.revision ||
    latest.revision !== chosen.revision ||
    full.digest !== latest.digest ||
    full.digest !== after.digest ||
    full.digest === before.digest ||
    full.encoded !== 90 ||
    full.reused !== 810
  )
    return yield* failure(
      "Requested export did not publish the chosen live revision incrementally",
    );
  yield* metrics("Requested full MP4 + verify_item + review_media", full);

  const terminal = yield* Effect.gen(function* () {
    const doc = yield* compose;

    if (
      !doc.desktopRender ||
      doc.composition.revision !== chosen.revision ||
      !doc.composition.published
    )
      return yield* failure("Terminal did not discover the completed desktop item");

    return yield* render(dir, chosen.revision, still);
  }).pipe(Effect.provide(Mcp.layer(base, cli(base, CUTFAC_GPU_SOURCE_ROOT))));

  if (terminal.reused !== 1) return yield* failure("Expected a warm frame from the terminal");
  yield* unchanged(dir, after);
  yield* metrics("Terminal after completion", terminal);
  const end = yield* renderer.snapshot;

  if (end.uploads < uploads + 6 || end.windows !== 1 || end.loads !== 1)
    return yield* failure("Unexpected hidden renderer activity");
  yield* report(`Desktop: ${end.windows} hidden Metal renderer, ${end.uploads} GPU uploads`);
});

runDesktop(run);
