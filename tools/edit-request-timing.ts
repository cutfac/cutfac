// Measures edit request acceptance and material preparation through the HTTP API and a fake agent.
// material and done are when a 5 ms poll sees them; spawn is when the fake agent starts
// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Clock, Console, Duration, Effect, FileSystem, Fiber } from "effect";
import { Option, Path, Ref, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { LiveComposition as LiveFilm, timeline } from "../src/core/composition.ts";
import { whichIn } from "../src/core/process.ts";
import { ItemDoc } from "../src/core/schema.ts";

const USAGE = "Usage: bun tools/edit-request-timing.ts --tree <tree> --out <output> [--n 20]";

class ToolError extends Schema.TaggedError<ToolError>()("ToolError", {
  message: Schema.String,
}) {}

const failure = (message: string) => new ToolError({ message }),
  usage = (message: string) => failure(`${message}\n${USAGE}`),
  labeled = (label: string) => (cause: { readonly message: string }) =>
    failure(`${label}: ${cause.message}`),
  integer = Schema.decodeUnknownEffect(
    Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  );

const fixed = (value: number) => value.toFixed(3),
  nowMs = Effect.map(Clock.currentTimeNanos, (nanos) => Number(nanos) / 1_000_000),
  opt = Schema.optional,
  S = Schema.String,
  B = Schema.Boolean,
  St = Schema.Struct,
  Arr = Schema.Array,
  ItemDetail = St({ id: S, running: opt(B), doc: ItemDoc }),
  EditReceipt = St({ feedbackId: S, sent: S, item: ItemDetail, warnings: opt(Arr(S)) }),
  ItemSummary = St({ id: S, title: S, hasComposition: opt(B) });

type Row = [mode: string, iteration: string, metric: string, ms: number];

type OtherState = { readonly id: string; readonly revision: string; readonly live: LiveFilm };

type ParsedArgs = { readonly tree: string; readonly out: string; readonly count: number };

const parseArgv = Effect.fnUntraced(function* (argv: ReadonlyArray<string>) {
    const flags = new Map<string, string>();

    for (let index = 0; index < argv.length; index += 2) {
      const arg = argv[index] ?? "",
        value = argv[index + 1];

      if (arg !== "--tree" && arg !== "--out" && arg !== "--n")
        return yield* usage(`${arg} is not an option`);

      if (value === undefined) return yield* usage(`${arg} needs a value`);
      flags.set(arg, value);
    }

    const tree = flags.get("--tree"),
      out = flags.get("--out"),
      raw = flags.get("--n") ?? "20";

    if (tree === undefined || out === undefined) return yield* failure(USAGE);
    const count = yield* integer(raw).pipe(Effect.mapError(() => usage(`Bad --n ${raw}`)));

    return { tree, out, count };
  }),
  fakeClaude = `#!/bin/sh
PATH=/bin:/usr/bin
if [ -n "$CUTFAC_EDIT_TIMING_SPAWN_LOG" ]; then
  /usr/bin/perl -MTime::HiRes=time -e 'printf "%.6f\\n", time()' >> "$CUTFAC_EDIT_TIMING_SPAWN_LOG"
fi
head -n 1 >/dev/null
printf '%s\\n' '{"type":"system","subtype":"init","session_id":"sess-timing"}'
printf '%s\\n' '{"type":"result","subtype":"success","session_id":"sess-timing","result":"Done."}'
`,
  unusedFake = '#!/bin/sh\necho "fake agent is not used by edit-request-timing" >&2\nexit 1\n',
  contextReady = (item: typeof ItemDetail.Type, id: string) => {
    const ctx = item.doc.feedback.find((entry) => entry.id === id)?.context;

    if (ctx === undefined || ctx.preparing === true) return Effect.succeed(false);

    return (ctx.warnings?.length ?? 0) === 0
      ? Effect.succeed(true)
      : Effect.as(Console.error(`Material ${id} warnings: ${ctx.warnings?.join("; ")}`), true);
  },
  pickSubject = (live: LiveFilm) => {
    for (const { scene, from, until } of timeline(live.film)) {
      const layer = scene.layers.find((entry) => entry.kind === "box") ?? scene.layers[0];

      if (layer !== undefined && until > from)
        return { sceneId: scene.id, layerId: layer.id, range: { from, until } };
    }

    return undefined;
  },
  summarize = (rows: ReadonlyArray<Row>) => {
    const groups = new Map<string, Array<number>>();

    for (const [mode, iteration, metric, ms] of rows) {
      if (iteration === "cold") continue;
      const key = `${mode}\u0000${metric}`;
      groups.set(key, (groups.get(key) ?? []).concat(ms));
    }

    const lines = ["mode,metric,n,p50,p95"];

    for (const [key, values] of groups) {
      const [mode = "", metric = ""] = key.split("\u0000"),
        sorted = values.toSorted((a, b) => a - b),
        at = (percent: number) =>
          sorted[Math.max(1, Math.ceil((percent / 100) * sorted.length)) - 1] ?? 0;

      lines.push([mode, metric, String(sorted.length), fixed(at(50)), fixed(at(95))].join(","));
    }

    return lines.join("\n");
  },
  requestJson = Effect.fnUntraced(function* <A>(
    request: HttpClientRequest.HttpClientRequest,
    schema: Schema.Decoder<A>,
    label: string,
  ) {
    const response = yield* HttpClient.execute(request).pipe(Effect.mapError(labeled(label))),
      text = yield* response.text.pipe(Effect.mapError(labeled(label))),
      decode = Schema.decodeEffect(Schema.fromJsonString(schema));

    if (response.status < 200 || response.status >= 300)
      return yield* failure(`${label}: HTTP ${response.status}: ${text}`);

    return yield* decode(text).pipe(Effect.mapError(labeled(label)));
  }),
  getJson = <A>(schema: Schema.Decoder<A>, url: string, label: string) =>
    requestJson(HttpClientRequest.get(url), schema, label),
  postJson = <A>(schema: Schema.Decoder<A>, url: string, body: Schema.Json, label: string) =>
    requestJson(
      HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
      schema,
      label,
    ),
  getItem = (baseUrl: string, itemId: string) =>
    getJson(ItemDetail, `${baseUrl}/api/item?id=${encodeURIComponent(itemId)}`, "GET /api/item"),
  fetchLive = Effect.fnUntraced(function* (baseUrl: string, itemId: string) {
    const label = "GET /api/item/composition",
      live = yield* getJson(
        Schema.NullOr(LiveFilm),
        `${baseUrl}/api/item/composition?id=${encodeURIComponent(itemId)}`,
        label,
      );

    if (live === null) return yield* failure(`${label}: item ${itemId} has no live composition`);

    return live;
  });

const run = Effect.fn("editRequestTiming.run")(function* (args: ParsedArgs) {
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path,
    tree = path.resolve(args.tree),
    outDir = path.resolve(args.out),
    wsDir = path.join(outDir, "ws"),
    envDir = path.join(outDir, "env"),
    fakeBin = path.join(outDir, "fake-bin"),
    spawnLog = path.join(outDir, "spawns.log"),
    demoScript = path.join(tree, "tools/composition-demo.ts"),
    cli = path.join(tree, "src/cli.ts"),
    env = {
      HOME: envDir,
      CLAUDE_CONFIG_DIR: path.join(envDir, "claude"),
      CODEX_HOME: path.join(envDir, "codex"),
      XDG_CONFIG_HOME: path.join(envDir, "xdg"),
      CUTFAC_DESKTOP_DATA: path.join(envDir, "desktop-data"),
      CUTFAC_LOG_DIR: path.join(envDir, "logs"),
    };

  if (!(yield* fs.exists(demoScript).pipe(Effect.orElseSucceed(() => false))))
    return yield* failure(`No composition-demo tool at ${demoScript}`);

  if (
    (yield* fs.exists(outDir).pipe(Effect.orElseSucceed(() => false))) &&
    (yield* fs.readDirectory(outDir).pipe(Effect.mapError(labeled(`Cannot read ${outDir}`))))
      .length > 0
  )
    return yield* failure(`${outDir} is not empty; give a fresh --out folder`);

  for (const dir of [outDir, fakeBin, ...Object.values(env)])
    yield* fs
      .makeDirectory(dir, { recursive: true })
      .pipe(Effect.mapError(labeled(`Cannot create ${dir}`)));

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      for (const [name, script] of Object.entries({
        claude: fakeClaude,
        codex: unusedFake,
        opencode: unusedFake,
      })) {
        const file = path.join(fakeBin, name);
        yield* fs.writeFileString(file, script).pipe(Effect.mapError(labeled(file)));
        yield* fs.chmod(file, 0o755).pipe(Effect.mapError(labeled(`Cannot chmod ${file}`)));
      }

      yield* fs.writeFileString(spawnLog, "").pipe(Effect.mapError(labeled(spawnLog)));

      const ffmpeg = Bun.which("ffmpeg"),
        ffprobe = Bun.which("ffprobe");

      if (ffmpeg === null || ffprobe === null)
        return yield* failure("ffmpeg and ffprobe must be installed on this machine");

      for (const [name, target] of Object.entries({ bun: process.execPath, ffmpeg, ffprobe })) {
        const link = path.join(fakeBin, name);
        yield* fs.symlink(target, link).pipe(Effect.mapError(labeled(`Cannot link ${link}`)));
      }

      const restrictedPath = [fakeBin, "/bin", "/usr/bin"].join(":");

      for (const agent of ["claude", "codex", "opencode"]) {
        const resolved = Option.getOrUndefined(yield* whichIn(agent, restrictedPath)),
          expected = path.join(fakeBin, agent),
          elsewhere = yield* Effect.forEach(["/bin", "/usr/bin"], (dir) => whichIn(agent, dir));

        if (resolved !== expected || elsewhere.some((found) => Option.isSome(found)))
          return yield* failure(`Refusing to run: ${agent} resolves to ${resolved ?? "nothing"}`);
      }

      for (const tool of ["bun", "ffmpeg"])
        if (Option.isNone(yield* whichIn(tool, restrictedPath)))
          return yield* failure(`${tool} is not on the restricted PATH ${restrictedPath}`);

      const childEnv = {
        PATH: restrictedPath,
        ...env,
        CUTFAC_EDIT_TIMING_SPAWN_LOG: spawnLog,
        LANG: process.env.LANG ?? "en_US.UTF-8",
        TMPDIR: process.env.TMPDIR ?? envDir,
      };

      const demo = yield* spawner
          .spawn(
            ChildProcess.make(process.execPath, [demoScript, wsDir, "--drafts"], {
              cwd: outDir,
              env: childEnv,
              extendEnv: false,
              stdout: "pipe",
              stderr: "pipe",
              forceKillAfter: "3 seconds",
            }),
          )
          .pipe(Effect.mapError(labeled("Cannot start composition-demo"))),
        [output, code] = yield* Effect.all(
          [
            demo.all.pipe(Stream.decodeText(), Stream.mkString),
            demo.exitCode.pipe(Effect.match({ onFailure: () => 1, onSuccess: Number })),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.mapError(labeled("composition-demo")));

      if (code !== 0)
        return yield* failure(`composition-demo exited with code ${code}\n${output.slice(-4000)}`);

      const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
      probe.stop(true);

      const port = probe.port,
        baseUrl = `http://127.0.0.1:${port}`;

      const handle = yield* spawner
        .spawn(
          ChildProcess.make(
            process.execPath,
            [cli, "serve", "--workspace", wsDir, "--port", String(port), "--host", "127.0.0.1"],
            {
              cwd: outDir,
              env: childEnv,
              extendEnv: false,
              stdin: "ignore",
              stdout: "ignore",
              stderr: "ignore",
              forceKillAfter: "3 seconds",
            },
          ),
        )
        .pipe(Effect.mapError(labeled("Cannot start server")));

      const serverStarted = yield* nowMs;

      for (;;) {
        if (!(yield* handle.isRunning)) {
          const exitCode = yield* handle.exitCode.pipe(
            Effect.match({ onFailure: () => 1, onSuccess: Number }),
          );

          return yield* failure(`Server exited with code ${exitCode}`);
        }

        const ok = yield* HttpClient.get(`${baseUrl}/api/health`).pipe(
          Effect.map((response) => response.status === 200),
          Effect.orElseSucceed(() => false),
        );

        if (ok) break;

        if ((yield* nowMs) - serverStarted >= 30000)
          return yield* failure("Server did not become ready within 30s");
        yield* Effect.sleep(Duration.millis(50));
      }

      const summaries = yield* getJson(Schema.Array(ItemSummary), `${baseUrl}/api/items`, "items"),
        target = summaries.find((item) => item.title === "여름 일기");

      if (target === undefined) return yield* failure(`No "여름 일기" item in demo workspace`);

      const targetLive = yield* fetchLive(baseUrl, target.id),
        targetMedia = targetLive.film.output,
        editUrl = `${baseUrl}/api/item/edit?id=${encodeURIComponent(target.id)}`,
        rows = yield* Ref.make<Array<Row>>([]),
        addRows = (added: ReadonlyArray<Row>) =>
          Ref.update(rows, (current) => current.concat(added)),
        waitForMaterial = Effect.fnUntraced(function* (
          receipt: typeof EditReceipt.Type,
          started: number,
          acceptedAt: number,
        ) {
          if (yield* contextReady(receipt.item, receipt.feedbackId)) return acceptedAt;
          const deadline = started + 10000;

          while ((yield* nowMs) <= deadline) {
            const item = yield* getItem(baseUrl, target.id);

            if (yield* contextReady(item, receipt.feedbackId)) return yield* nowMs;
            yield* Effect.sleep(Duration.millis(5));
          }

          return yield* failure(`Material for ${receipt.feedbackId} was not ready within 10s`);
        }),
        waitForRunDone = Effect.fnUntraced(function* (feedbackId: string, started: number) {
          const deadline = started + 120000;

          while ((yield* nowMs) <= deadline) {
            const item = yield* getItem(baseUrl, target.id),
              feedback = item.doc.feedback.find((entry) => entry.id === feedbackId),
              status = feedback?.run?.status;

            if (status === "failed" || status === "stopped")
              return yield* failure(`${feedbackId} ${status}: ${feedback?.run?.error ?? ""}`);

            if (status === "done" && item.running !== true) return yield* nowMs;
            yield* Effect.sleep(Duration.millis(5));
          }

          return yield* failure(`Run for request ${feedbackId} did not finish within 120s`);
        }),
        decodeSeconds = Schema.decodeUnknownOption(Schema.FiniteFromString),
        readSpawnTimes = Effect.fnUntraced(function* () {
          const text = yield* fs.readFileString(spawnLog).pipe(Effect.orElseSucceed(() => ""));

          return text.split("\n").flatMap((line) => {
            const trimmed = line.trim(),
              seconds = decodeSeconds(trimmed);

            return trimmed !== "" && Option.isSome(seconds) ? [seconds.value * 1000] : [];
          });
        }),
        listed = summaries
          .map((item) => `${item.id}:hasComposition=${item.hasComposition === true}`)
          .join(", "),
        otherItem = summaries.find((item) => item.id !== target.id && item.hasComposition === true),
        other =
          otherItem === undefined
            ? undefined
            : { id: otherItem.id, live: yield* fetchLive(baseUrl, otherItem.id) },
        otherRef = yield* Ref.make<Option.Option<OtherState>>(Option.none()),
        postEdit = Effect.fnUntraced(function* (mode: "queue" | "agent") {
          const started = yield* nowMs,
            body = {
              agent: mode === "queue" ? "queue" : "claude",
              body: "Make the first two seconds tighter.",
              media: targetMedia,
              timecode: 1,
              end: 2.5,
              revision: targetLive.revision,
            },
            request = mode === "queue" ? body : { ...body, delivery: "queue" },
            receipt = yield* postJson(EditReceipt, editUrl, request, "POST /api/item/edit"),
            acceptedAt = yield* nowMs;

          if (mode === "agent" && receipt.sent !== "claude")
            return yield* failure(`Agent request was not sent to claude (sent=${receipt.sent})`);

          return { receipt, started, acceptedAt };
        }),
        runOther = Effect.fnUntraced(function* (iteration: number) {
          const state = Option.getOrUndefined(yield* Ref.get(otherRef));

          if (state === undefined) return Option.none<number>();
          const subject = pickSubject(state.live);

          if (subject === undefined)
            return yield* failure(`Other item ${state.id} has no movable layer`);

          const started = yield* nowMs,
            saved = yield* postJson(
              LiveFilm,
              `${baseUrl}/api/item/composition/command?id=${encodeURIComponent(state.id)}`,
              {
                revision: state.revision,
                command: { kind: "move", ...subject, dx: 0, dy: iteration % 2 === 0 ? 12 : -12 },
              },
              "POST /api/item/composition/command",
            ),
            ended = yield* nowMs;

          const next = { id: state.id, revision: saved.revision, live: saved };
          yield* Ref.set(otherRef, Option.some(next));

          return Option.some(ended - started);
        }),
        waitForSpawn = Effect.fnUntraced(function* (feedbackId: string, spawnCount: number) {
          const deadline = (yield* nowMs) + 30000;

          for (;;) {
            if ((yield* nowMs) > deadline)
              return yield* failure(`Fake claude did not spawn for ${feedbackId}`);
            const spawned = (yield* readSpawnTimes())[spawnCount];

            if (spawned !== undefined) return spawned;
            yield* Effect.sleep(Duration.millis(5));
          }
        });

      if (otherItem === undefined)
        yield* Console.log(`other skipped: no other live film item (items: ${listed})`);
      else if (other === undefined || pickSubject(other.live) === undefined)
        yield* Console.log(`other skipped: item ${otherItem.id} has no movable layer`);
      else
        yield* Ref.set(
          otherRef,
          Option.some({ id: other.id, revision: other.live.revision, live: other.live }),
        );

      for (let iteration = 0; iteration <= args.count; iteration++) {
        const label = iteration === 0 ? "cold" : String(iteration),
          { receipt, started, acceptedAt } = yield* postEdit("queue"),
          otherFiber = yield* Effect.forkChild(runOther(iteration)),
          materialAt = yield* waitForMaterial(receipt, started, acceptedAt),
          otherMs = yield* Fiber.join(otherFiber);

        yield* addRows([
          ["queue", label, "accept", acceptedAt - started],
          ["queue", label, "material", materialAt - started],
          ...Option.toArray(Option.map(otherMs, (ms): Row => ["queue", label, "other", ms])),
        ]);
      }

      for (let iteration = 0; iteration <= args.count; iteration++) {
        const label = iteration === 0 ? "cold" : String(iteration),
          spawnCount = (yield* readSpawnTimes()).length,
          { receipt, started, acceptedAt } = yield* postEdit("agent"),
          materialAt = yield* waitForMaterial(receipt, started, acceptedAt),
          spawnAt = yield* waitForSpawn(receipt.feedbackId, spawnCount),
          doneAt = yield* waitForRunDone(receipt.feedbackId, started);

        yield* addRows([
          ["agent", label, "accept", acceptedAt - started],
          ["agent", label, "material", materialAt - started],
          ["agent", label, "spawn", spawnAt - started],
          ["agent", label, "done", doneAt - started],
        ]);
      }

      const allRows = yield* Ref.get(rows),
        csv = [
          "mode,i,metric,ms",
          ...allRows.map(([mode, iteration, metric, ms]) =>
            [mode, iteration, metric, fixed(ms)].join(","),
          ),
        ].join("\n"),
        timingCsv = path.join(outDir, "timing.csv");

      yield* fs.writeFileString(timingCsv, `${csv}\n`).pipe(Effect.mapError(labeled(timingCsv)));
      yield* Console.log(summarize(allRows));
    }),
  );
});

BunRuntime.runMain(
  Effect.gen(function* () {
    yield* run(yield* parseArgv(Bun.argv.slice(2)));
  }).pipe(
    Effect.catchTag("ToolError", (error) =>
      Effect.andThen(Console.error(error.message), Effect.fail(error)),
    ),
    Effect.provide([BunServices.layer, FetchHttpClient.layer]),
  ),
  { disableErrorReporting: true },
);
