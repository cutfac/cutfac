import { describe, expect } from "bun:test";

import { Effect, Fiber, Layer, Option, Queue, Ref, Result, Schema, Stream } from "effect";

import { type RunInput, RunRegistry } from "../src/core/agentRun.ts";
import { acceptEdit, steerEdit } from "../src/core/editAccept.ts";
import { admitAttachments } from "../src/core/feedbackAdmission.ts";
import {
  addFeedback,
  createItem,
  getItem,
  type Item,
  resolveFeedback,
  updateItem,
} from "../src/core/items.ts";
import { changePlanning, preparePlanning, readPlanning } from "../src/core/planningStore.ts";
import { feedbackForRequest } from "../src/core/requestKey.ts";
import { setRun } from "../src/core/runQueue.ts";
import { makeRunRegistry } from "../src/core/runRegistry.ts";
import { ItemDoc } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { eventually, testEffect } from "./effect.ts";
import { ask, asked, endings, ended, fakeClaude } from "./fakeAgent.ts";
import { openBoard } from "./filmRowFixtures.ts";
import { type BoardServer, boardServer, decodedOf, jsonOf } from "./routeSupport.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace, type TestServices } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Request keys"), fakeAgents));

const idleRuns = makeRunRegistry<RunInput, never>({
  key: (input) => input.itemId,
  subject: (input) => input.feedbackId,
  busy: "Already running",
  runner: () => Effect.never,
});

it.live(
  "a started run's first and replay receipts describe the same item bytes as their tokens",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      yield* (yield* FakeAgentDir).bin("claude", "exit 0");
      const runs = yield* idleRuns;
      const server = yield* boardServer({ runs: Layer.succeed(RunRegistry, runs) });
      const item = yield* createItem({ title: "Clip" });
      const file = `${item.dir}/item.yaml`;

      const snapshot = Schema.Struct({
        item: Schema.Struct({ doc: ItemDoc, revisions: Schema.Struct({ item: Schema.String }) }),
        feedbackId: Schema.String,
      });

      const body = { agent: "claude", body: "Edit", requestKey: "early" };

      for (let send = 0; send < 2; send++) {
        const response = yield* server.sendJson("POST", `/api/item/edit?id=${item.id}`, body);
        const receipt = yield* decodedOf(snapshot, response);
        expect(Option.getOrThrow(yield* runs.active(item.id)).input.feedbackId).toBe(
          receipt.feedbackId,
        );
        expect(receipt.item.revisions.item).toBe(yield* ws.digest(file));
        expect(receipt.item.doc).toEqual(yield* ws.readYaml(file, ItemDoc));
      }
    }),
);

it.live(
  "a steer has its replay key by delivery and is never sent twice after an owner change",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Clip" });
      const { feedback } = yield* addFeedback(item.id, { body: "First" });
      const registry = yield* idleRuns;
      const deliveries = yield* Ref.make(0);
      const requestKey = "change-owner";

      const runs = RunRegistry.of({
        ...registry,
        active: () =>
          Effect.succeedSome({
            input: { itemId: item.id, feedbackId: feedback.id, agent: "claude" as const },
            steer: () =>
              Effect.gen(function* () {
                yield* Ref.update(deliveries, (n) => n + 1);
                const file = `${item.dir}/item.yaml`;
                const doc = yield* ws.readYaml(file, ItemDoc);
                yield* ws.writeYaml(file, ItemDoc, { ...doc, created: "2030-01-01T00:00:00.000Z" });

                return true;
              }).pipe(Effect.orDie),
          }),
      });

      const server = yield* boardServer({ runs: Layer.succeed(RunRegistry, runs) });

      const post = server.sendJson("POST", `/api/item/edit?id=${item.id}`, {
        agent: "claude",
        delivery: "steer",
        body: "Louder",
        requestKey,
        ifMatch: { owner: item.doc.created ?? "" },
      });

      const first = yield* post;
      expect(first.status).toBe(409);
      expect(yield* jsonOf(first)).not.toHaveProperty("stale");
      const again = yield* post;
      expect(again.status).toBe(200);
      expect(yield* decodedOf(Receipt, again)).toMatchObject({
        feedbackId: feedback.id,
        steered: true,
      });
      expect(yield* Ref.get(deliveries)).toBe(1);
      expect((yield* getItem(item.id)).doc.feedback[0]?.followUps).toMatchObject([{ requestKey }]);
    }),
);

const Shown = Schema.Struct({ id: Schema.String, waiting: Schema.optionalKey(Schema.String) });

const Receipt = Schema.Struct({
  item: Schema.Struct({ doc: Schema.Struct({ feedback: Schema.Array(Shown) }) }),
  feedbackId: Schema.String,
  sent: Schema.String,
  steered: Schema.optional(Schema.Boolean),
});

type SteerReceipt = { readonly feedbackId: string; readonly steered?: boolean | undefined };

const expectSteeredOnce = Effect.fnUntraced(function* (
  server: BoardServer,
  release: Effect.Effect<void>,
  requestKey: string,
  receipts: ReadonlyArray<SteerReceipt>,
) {
  const entry = (yield* getItem("clip")).doc.feedback[0];

  expect(receipts.every((receipt) => receipt.feedbackId === entry?.id)).toBe(true);
  expect(receipts.map((receipt) => receipt.steered)).toEqual([true, true]);
  expect(entry?.followUps).toHaveLength(1);
  expect(entry?.followUps?.[0]).toMatchObject({ body: "Make it louder", requestKey });

  const { events } = yield* server.runs.subscribe("clip");

  const collected = yield* events.pipe(
    Stream.takeUntil(ended),
    Stream.runCollect,
    Effect.forkScoped,
  );

  yield* release;
  const seen = yield* Fiber.join(collected);

  expect(seen.filter((event) => event.type === "follow-up")).toHaveLength(1);
});

const interleavedServer = Effect.fnUntraced(function* <E>(
  item: Item,
  change: Effect.Effect<void, E, TestServices>,
) {
  const ws = yield* Workspace;
  const services = yield* Effect.context<TestServices>();
  const once = yield* Effect.cached(change.pipe(Effect.provideContext(services), Effect.orDie));

  return yield* boardServer().pipe(
    Effect.provideService(Workspace, {
      ...ws,
      readText: (path) =>
        ws
          .readText(path)
          .pipe(Effect.tap(() => (path === `${item.dir}/item.yaml` ? once : Effect.void))),
    }),
  );
});

const storedSteer = Effect.fnUntraced(function* (id: string) {
  const { feedback } = yield* addFeedback(id, { body: "First" });
  const input = { body: "Louder", requestKey: "steered" };
  const saved = yield* steerEdit(id, feedback.id, input, () => Effect.succeed(true));

  return { ...Option.getOrThrow(saved), input };
});

describe("request keys", () => {
  it.live("planning replays a steer without checkpointing a newer draft", () =>
    Effect.gen(function* () {
      const { item, base, parent, plan } = yield* openBoard();
      const { input } = yield* storedSteer(item.id);
      yield* changePlanning(item.id, {
        kind: "draft",
        base,
        expected: null,
        value: { kind: "board", plan: { ...plan, title: "New draft" } },
      });
      const before = yield* readPlanning(item);

      const replay = yield* preparePlanning(item.id, {
        ...input,
        creative: { kind: "board", base, parent },
      });

      expect(yield* readPlanning(item)).toEqual(before);
      expect(replay).toMatchObject({ duplicate: true, steered: true });
    }),
  );

  it.live("attachment admission replays a steer before validating a missing pointer", () =>
    Effect.gen(function* () {
      const { id } = yield* createItem({ title: "Clip" });
      const { input } = yield* storedSteer(id);

      const admission = yield* admitAttachments(id, {
        ...input,
        pointers: [{ kind: "item", item: { id: "gone" } }],
      });

      const replay = Option.getOrThrow(Result.getFailure(admission));
      expect(replay).toMatchObject({ duplicate: true, steered: true });
    }),
  );

  it.live("a follow-up is a duplicate even when its parent is the latest entry", () =>
    Effect.gen(function* () {
      const { id } = yield* createItem({ title: "Clip" });
      const { item, input, feedback } = yield* storedSteer(id);

      expect(feedbackForRequest(item, input.requestKey, feedback)).toMatchObject({
        duplicate: true,
        steered: true,
      });
    }),
  );

  for (const operation of ["acceptEdit", "addFeedback"] as const) {
    it.live(`${operation} replays a stored follow-up instead of appending a request`, () =>
      Effect.gen(function* () {
        const { id } = yield* createItem({ title: "Clip" });
        const { feedback, input } = yield* storedSteer(id);
        yield* addFeedback(id, { body: "Later" });

        const replay = yield* operation === "acceptEdit"
          ? acceptEdit(id, input)
          : addFeedback(id, input);

        expect(replay).toMatchObject({
          duplicate: true,
          steered: true,
          feedback: { id: feedback.id },
        });
        expect((yield* getItem(id)).doc.feedback).toHaveLength(2);
      }),
    );
  }

  it.live("a steer saved during queued dispatch is reported as a follow-up", () =>
    Effect.gen(function* () {
      const { id } = yield* createItem({ title: "Clip" });
      const { item, feedback } = yield* addFeedback(id, { body: "First" });
      const input = { body: "Louder", requestKey: "steered" };

      const server = yield* interleavedServer(
        item,
        Effect.asVoid(steerEdit(id, feedback.id, input, () => Effect.succeed(true))),
      );

      const response = yield* server.sendJson("POST", `/api/item/edit?id=${id}`, {
        ...input,
        agent: "queue",
      });

      expect(yield* decodedOf(Receipt, response)).toMatchObject({
        feedbackId: feedback.id,
        steered: true,
      });
    }),
  );

  it.live("media removed during dispatch rejects both sends without recording an answer", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Clip" });
      const { feedback } = yield* addFeedback(item.id, { body: "Reduce the noise" });

      yield* setRun(item.id, feedback.id, {
        agent: "claude",
        status: "done",
        startedAt: feedback.at,
        reply: "Which file?",
      });
      const before = yield* updateItem(item.id, { status: "done" });
      const file = `${item.dir}/a.mp4`;

      yield* ws.writeText(file, "video");
      const server = yield* interleavedServer(item, ws.remove(file));

      const send = () =>
        server.sendJson("POST", `/api/item/edit?id=${item.id}`, {
          agent: "queue",
          body: "This file",
          media: "a.mp4",
          requestKey: "media",
        });

      expect((yield* send()).status).toBe(400);
      expect((yield* send()).status).toBe(400);
      expect((yield* getItem(item.id)).doc).toStrictEqual(before.doc);
    }),
  );

  it.live("a concurrent duplicate wins even when its canvas selection has since disappeared", () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Canvas" });

      yield* changePlanning(item.id, {
        kind: "canvas",
        ops: [{ op: "add", item: { kind: "note", id: "n1", x: 0, y: 0, text: "note" } }],
      });
      const input = { body: "Change", requestKey: "canvas", canvas: { selected: ["n1"] } };

      const server = yield* interleavedServer(
        item,
        Effect.gen(function* () {
          yield* acceptEdit(item.id, input);
          yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "remove", id: "n1" }] });
        }),
      );

      const response = yield* server.sendJson("POST", `/api/item/edit?id=${item.id}`, {
        ...input,
        agent: "queue",
      });

      expect(response.status).toBe(200);
      const receipt = yield* decodedOf(Receipt, response);

      expect((yield* getItem(item.id)).doc.feedback).toMatchObject([
        { id: receipt.feedbackId, requestKey: input.requestKey },
      ]);
    }),
  );

  it.live("a concurrent duplicate leaves a newer storyboard draft uncommitted", () =>
    Effect.gen(function* () {
      const { item, base, parent, plan } = yield* openBoard();

      const input = {
        body: "Revise",
        requestKey: "revise",
        creative: { kind: "board" as const, base, parent },
      };

      const server = yield* interleavedServer(
        item,
        Effect.gen(function* () {
          yield* acceptEdit(item.id, input);
          yield* changePlanning(item.id, {
            kind: "draft",
            base,
            expected: null,
            value: { kind: "board", plan: { ...plan, title: "Next idea" } },
          });
        }),
      );

      const response = yield* server.sendJson("POST", `/api/item/edit?id=${item.id}`, {
        ...input,
        agent: "queue",
      });

      expect(response.status).toBe(200);
      const receipt = yield* decodedOf(Receipt, response);
      const stored = yield* getItem(item.id);
      const book = yield* readPlanning(stored);

      expect(stored.doc.feedback.filter((f) => f.requestKey === input.requestKey)).toMatchObject([
        { id: receipt.feedbackId },
      ]);
      expect(book.versions).toHaveLength(1);
      expect(book.current).toBe(base);
      expect(book.drafts).toMatchObject([{ base, value: { plan: { title: "Next idea" } } }]);
    }),
  );

  it.live(
    "a repeated POST with the same requestKey returns the first request and dispatches once",
    () =>
      Effect.gen(function* () {
        const { release } = yield* fakeClaude;
        const server = yield* boardServer();

        yield* server.sendJson("POST", "/api/items", { title: "Clip" });

        const body = { agent: "claude", body: "First", requestKey: "send-once" };
        const first = yield* server.sendJson("POST", "/api/item/edit?id=clip", body);
        const again = yield* server.sendJson("POST", "/api/item/edit?id=clip", body);

        expect(first.status).toBe(200);
        expect(again.status).toBe(200);

        const one = yield* decodedOf(Receipt, first);
        const two = yield* decodedOf(Receipt, again);

        expect(two.feedbackId).toBe(one.feedbackId);
        expect(two.sent).toBe(one.sent);
        expect(two.steered).toBeUndefined();
        expect((yield* getItem("clip")).doc.feedback).toMatchObject([
          { id: one.feedbackId, body: "First", requestKey: "send-once" },
        ]);

        const after = yield* endings(server, "clip", 1);

        yield* release;
        expect(yield* Queue.take(after)).toBe("done");
        expect(yield* asked).toEqual(["First"]);
      }),
  );

  it.live(
    "a repeated POST for a request whose send failed after recording it makes its material and starts it when first in line",
    () =>
      Effect.gen(function* () {
        const { release } = yield* fakeClaude;
        const server = yield* boardServer();
        yield* server.sendJson("POST", "/api/items", { title: "Clip" });
        const claude = { agent: "claude" as const };
        const ahead = yield* addFeedback("clip", { body: "Ahead" }, claude);
        const body = { agent: "claude", body: "First", requestKey: "half-sent" };
        const recorded = yield* addFeedback("clip", body, claude, { preparing: true });

        const resend = Effect.flatMap(
          server.sendJson("POST", "/api/item/edit?id=clip", body),
          (response) => decodedOf(Receipt, response),
        );

        const behind = yield* resend;

        expect(behind.feedbackId).toBe(recorded.feedback.id);
        expect(Option.isNone(yield* server.runs.active("clip"))).toBe(true);

        yield* eventually(
          Effect.map(
            getItem("clip"),
            (item) => item.doc.feedback.at(-1)?.context?.preparing === undefined,
          ),
        ).pipe(Effect.timeout("2 seconds"));
        yield* resolveFeedback("clip", ahead.feedback.id, "Done elsewhere");

        const first = yield* resend;
        const shown = first.item.doc.feedback.find((entry) => entry.id === first.feedbackId);

        expect(first.sent).toBe("claude");
        expect(shown?.waiting).toBeUndefined();

        const after = yield* endings(server, "clip", 1);

        yield* release;
        expect(yield* Queue.take(after)).toBe("done");
        expect(yield* asked).toEqual(["First"]);
      }),
  );

  for (const concurrency of [1, 2]) {
    it.live(`steered POSTs with the same requestKey apply once at concurrency ${concurrency}`, () =>
      Effect.gen(function* () {
        const { release } = yield* fakeClaude;
        const server = yield* boardServer();
        yield* server.sendJson("POST", "/api/items", { title: "Clip" });
        yield* ask(server, "First");

        const body = {
          agent: "claude",
          body: "Make it louder",
          delivery: "steer",
          requestKey: "steer-once",
        };

        const post = () =>
          Effect.flatMap(server.sendJson("POST", "/api/item/edit?id=clip", body), (response) =>
            decodedOf(Receipt, response),
          );

        const receipts = yield* Effect.all([post(), post()], { concurrency });

        yield* expectSteeredOnce(server, release, body.requestKey, receipts);
      }),
    );
  }
});
