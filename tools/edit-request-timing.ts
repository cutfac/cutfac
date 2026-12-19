// Measures edit request acceptance and material preparation through the HTTP API and a fake agent.
// material and done are when a 5 ms poll sees them; spawn is when the fake agent starts
// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
  Clock,
  Console,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  Ref,
  Schema,
} from "effect";
import { FetchHttpClient } from "effect/http";

import { LiveComposition as LiveFilm, timeline } from "../src/core/composition.ts";
import {
  EditReceipt,
  fetchLive,
  getItem,
  getJson,
  ItemDetail,
  ItemSummary,
  postJson,
} from "./edit-request-timing-api.ts";
import { failure, labeled, parseArgv, type ParsedArgs } from "./edit-request-timing-args.ts";
import { prepareSetup } from "./edit-request-timing-setup.ts";

type Row = [mode: string, iteration: string, metric: string, ms: number];

type OtherState = { readonly id: string; readonly revision: string; readonly live: LiveFilm };

const fixed = (value: number) => value.toFixed(3);

const nowMs = Effect.map(Clock.currentTimeNanos, (nanos) => Number(nanos) / 1_000_000);

const contextReady = (item: typeof ItemDetail.Type, id: string) => {
  const ctx = item.doc.feedback.find((entry) => entry.id === id)?.context;

  if (ctx === undefined || ctx.preparing === true) return Effect.succeed(false);

  return (ctx.warnings?.length ?? 0) === 0
    ? Effect.succeed(true)
    : Effect.as(Console.error(`Material ${id} warnings: ${ctx.warnings?.join("; ")}`), true);
};

const pickSubject = (live: LiveFilm) => {
  for (const { scene, from, until } of timeline(live.film)) {
    const layer = scene.layers.find((entry) => entry.kind === "box") ?? scene.layers[0];

    if (layer !== undefined && until > from)
      return { sceneId: scene.id, layerId: layer.id, range: { from, until } };
  }

  return undefined;
};

const summarize = (rows: ReadonlyArray<Row>) => {
  const groups = new Map<string, Array<number>>();

  for (const [mode, iteration, metric, ms] of rows) {
    if (iteration === "cold") continue;
    const key = `${mode}\u0000${metric}`;
    groups.set(key, (groups.get(key) ?? []).concat(ms));
  }

  const lines = ["mode,metric,n,p50,p95"];

  for (const [key, values] of groups) {
    const [mode = "", metric = ""] = key.split("\u0000");
    const sorted = values.toSorted((a, b) => a - b);
    const at = (percent: number) =>
      sorted[Math.max(1, Math.ceil((percent / 100) * sorted.length)) - 1] ?? 0;

    lines.push([mode, metric, String(sorted.length), fixed(at(50)), fixed(at(95))].join(","));
  }

  return lines.join("\n");
};

const run = Effect.fn("editRequestTiming.run")(function* (args: ParsedArgs) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const { baseUrl, spawnLog, outDir } = yield* prepareSetup(args);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const summaries = yield* getJson(Schema.Array(ItemSummary), `${baseUrl}/api/items`, "items");
      const target = summaries.find((item) => item.title === "여름 일기");

      if (target === undefined) return yield* failure(`No "여름 일기" item in demo workspace`);

      const targetLive = yield* fetchLive(baseUrl, target.id);
      const targetMedia = targetLive.film.output;
      const editUrl = `${baseUrl}/api/item/edit?id=${encodeURIComponent(target.id)}`;
      const rows = yield* Ref.make<Array<Row>>([]);
      const addRows = (added: ReadonlyArray<Row>) =>
        Ref.update(rows, (current) => current.concat(added));

      const waitForMaterial = Effect.fnUntraced(function* (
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
      });

      const waitForRunDone = Effect.fnUntraced(function* (feedbackId: string, started: number) {
        const deadline = started + 120000;

        while ((yield* nowMs) <= deadline) {
          const item = yield* getItem(baseUrl, target.id);
          const feedback = item.doc.feedback.find((entry) => entry.id === feedbackId);
          const status = feedback?.run?.status;

          if (status === "failed" || status === "stopped")
            return yield* failure(`${feedbackId} ${status}: ${feedback?.run?.error ?? ""}`);

          if (status === "done" && item.running !== true) return yield* nowMs;
          yield* Effect.sleep(Duration.millis(5));
        }

        return yield* failure(`Run for request ${feedbackId} did not finish within 120s`);
      });

      const decodeSeconds = Schema.decodeUnknownOption(Schema.FiniteFromString);

      const readSpawnTimes = Effect.fnUntraced(function* () {
        const text = yield* fs.readFileString(spawnLog).pipe(Effect.orElseSucceed(() => ""));

        return text.split("\n").flatMap((line) => {
          const trimmed = line.trim();
          const seconds = decodeSeconds(trimmed);

          return trimmed !== "" && Option.isSome(seconds) ? [seconds.value * 1000] : [];
        });
      });

      const listed = summaries
        .map((item) => `${item.id}:hasComposition=${item.hasComposition === true}`)
        .join(", ");
      const otherItem = summaries.find(
        (item) => item.id !== target.id && item.hasComposition === true,
      );
      const other =
        otherItem === undefined
          ? undefined
          : { id: otherItem.id, live: yield* fetchLive(baseUrl, otherItem.id) };
      const otherRef = yield* Ref.make<Option.Option<OtherState>>(Option.none());

      const postEdit = Effect.fnUntraced(function* (mode: "queue" | "agent") {
        const started = yield* nowMs;
        const body = {
          agent: mode === "queue" ? "queue" : "claude",
          body: "Make the first two seconds tighter.",
          media: targetMedia,
          timecode: 1,
          end: 2.5,
          revision: targetLive.revision,
        };
        const request = mode === "queue" ? body : { ...body, delivery: "queue" };
        const receipt = yield* postJson(EditReceipt, editUrl, request, "POST /api/item/edit");
        const acceptedAt = yield* nowMs;

        if (mode === "agent" && receipt.sent !== "claude")
          return yield* failure(`Agent request was not sent to claude (sent=${receipt.sent})`);

        return { receipt, started, acceptedAt };
      });

      const runOther = Effect.fnUntraced(function* (iteration: number) {
        const state = Option.getOrUndefined(yield* Ref.get(otherRef));

        if (state === undefined) return Option.none<number>();
        const subject = pickSubject(state.live);

        if (subject === undefined)
          return yield* failure(`Other item ${state.id} has no movable layer`);

        const started = yield* nowMs;
        const saved = yield* postJson(
          LiveFilm,
          `${baseUrl}/api/item/composition/command?id=${encodeURIComponent(state.id)}`,
          {
            revision: state.revision,
            command: { kind: "move", ...subject, dx: 0, dy: iteration % 2 === 0 ? 12 : -12 },
          },
          "POST /api/item/composition/command",
        );
        const ended = yield* nowMs;

        const next = { id: state.id, revision: saved.revision, live: saved };
        yield* Ref.set(otherRef, Option.some(next));

        return Option.some(ended - started);
      });

      const waitForSpawn = Effect.fnUntraced(function* (feedbackId: string, spawnCount: number) {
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
        const label = iteration === 0 ? "cold" : String(iteration);
        const { receipt, started, acceptedAt } = yield* postEdit("queue");
        const otherFiber = yield* Effect.forkChild(runOther(iteration));
        const materialAt = yield* waitForMaterial(receipt, started, acceptedAt);
        const otherMs = yield* Fiber.join(otherFiber);

        yield* addRows([
          ["queue", label, "accept", acceptedAt - started],
          ["queue", label, "material", materialAt - started],
          ...Option.toArray(Option.map(otherMs, (ms): Row => ["queue", label, "other", ms])),
        ]);
      }

      for (let iteration = 0; iteration <= args.count; iteration++) {
        const label = iteration === 0 ? "cold" : String(iteration);
        const spawnCount = (yield* readSpawnTimes()).length;
        const { receipt, started, acceptedAt } = yield* postEdit("agent");
        const materialAt = yield* waitForMaterial(receipt, started, acceptedAt);
        const spawnAt = yield* waitForSpawn(receipt.feedbackId, spawnCount);
        const doneAt = yield* waitForRunDone(receipt.feedbackId, started);

        yield* addRows([
          ["agent", label, "accept", acceptedAt - started],
          ["agent", label, "material", materialAt - started],
          ["agent", label, "spawn", spawnAt - started],
          ["agent", label, "done", doneAt - started],
        ]);
      }

      const allRows = yield* Ref.get(rows);
      const csv = [
        "mode,i,metric,ms",
        ...allRows.map(([mode, iteration, metric, ms]) =>
          [mode, iteration, metric, fixed(ms)].join(","),
        ),
      ].join("\n");
      const timingCsv = path.join(outDir, "timing.csv");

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
