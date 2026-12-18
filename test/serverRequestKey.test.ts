import { describe, expect } from "bun:test";

import { Effect, Fiber, Layer, Option, Queue, Schema, Stream } from "effect";

import { addFeedback, getItem, resolveFeedback } from "../src/core/items.ts";
import { eventually, testEffect } from "./effect.ts";
import { ask, asked, endings, ended, fakeClaude } from "./fakeAgent.ts";
import { type BoardServer, boardServer, decodedOf } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Request keys"), fakeAgents));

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

describe("request keys", () => {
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

  it.live("a repeated steered follow-up with the same requestKey is applied to the run once", () =>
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

      const receipts = yield* Effect.all([post(), post()]);

      yield* expectSteeredOnce(server, release, body.requestKey, receipts);
    }),
  );

  it.live("concurrent steered POSTs with the same requestKey are applied to the run once", () =>
    Effect.gen(function* () {
      const { release } = yield* fakeClaude;
      const server = yield* boardServer();

      yield* server.sendJson("POST", "/api/items", { title: "Clip" });
      yield* ask(server, "First");

      const requestKey = "steer-concurrent";

      const send = () =>
        Effect.flatMap(
          server.sendJson("POST", "/api/item/edit?id=clip", {
            agent: "claude",
            body: "Make it louder",
            delivery: "steer",
            requestKey,
          }),
          (response) => decodedOf(Receipt, response),
        );

      const receipts = yield* Effect.all([send(), send()], { concurrency: 2 });

      yield* expectSteeredOnce(server, release, requestKey, receipts);
    }),
  );
});
