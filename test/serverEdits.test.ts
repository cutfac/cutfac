import { describe, expect } from "bun:test";

import { Effect, Fiber, Layer, Queue, Schema, Stream } from "effect";

import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { Feedback } from "../src/core/schema.ts";
import { testEffect } from "./effect.ts";
import { ask, asked, endings, fakeClaude, flagged } from "./fakeAgent.ts";
import { boardServer, decodedOf, jsonOf } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Line"), fakeAgents));

describe("routes", () => {
  it.live("trimming a storyboard command cannot bypass a stale film selection", () =>
    Effect.gen(function* () {
      const { sendJson } = yield* boardServer();
      const item = yield* createItem({ title: "Clip" });

      const response = yield* sendJson("POST", `/api/item/edit?id=${item.id}`, {
        agent: "queue",
        body: "  /storyboard",
        media: "missing.mp4",
        timecode: 2,
        revision: "wrong-revision",
      });

      expect(response.status).toBe(409);
      expect((yield* getItem(item.id)).doc.feedback).toHaveLength(0);
    }),
  );

  it.live("queues an edit request with a copyable prompt", () =>
    Effect.gen(function* () {
      const { send, sendJson } = yield* boardServer();

      yield* sendJson("POST", "/api/items", { title: "Hook", hook: "Wait for it" });

      const edit = yield* sendJson("POST", "/api/item/edit?id=hook", {
        agent: "queue",
        body: "Make the first second punchier",
      });

      expect(edit.status).toBe(200);

      const receipt = yield* jsonOf(edit);

      const queued = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ feedbackId: Schema.String, sent: Schema.String }),
      )(receipt);

      expect(receipt).not.toHaveProperty("prompt");
      expect(queued.sent).toBe("queue");

      const prompt = yield* decodedOf(
        Schema.Struct({ prompt: Schema.String }),
        yield* send(`/api/item/edit/prompt?id=hook&feedbackId=${queued.feedbackId}`),
      );

      expect(prompt.prompt).toContain("Request: Make the first second punchier");

      const stop = yield* sendJson("POST", "/api/item/edit/stop?id=hook", {});

      expect(yield* jsonOf(stop)).toEqual({ ok: true, stopped: false });

      const blank = yield* sendJson("POST", "/api/item/edit?id=hook", {
        agent: "queue",
        body: "",
      });

      expect(blank.status).toBe(400);
    }),
  );
});

describe("an item's waiting line", () => {
  it.live(
    "requests made while the agent works run after it, in order, and wait after a failure",
    () =>
      Effect.gen(function* () {
        const { release } = yield* fakeClaude;
        const server = yield* boardServer();

        yield* server.sendJson("POST", "/api/items", { title: "Clip" });

        const first = yield* ask(server, "First");
        const second = yield* ask(server, "Second. This one fails");
        const third = yield* ask(server, "Third");
        const dropped = yield* ask(server, "Dropped");

        expect([first.sent, second.sent, third.sent]).toEqual(["claude", "claude", "claude"]);
        expect(second.item).toMatchObject({
          running: true,
          doc: {
            feedback: [{ body: "First" }, { body: "Second. This one fails", waiting: "claude" }],
          },
        });

        const reworded = yield* server.sendJson("POST", "/api/item/edit/reword?id=clip", {
          feedbackId: third.feedbackId,
          body: "Third, louder",
        });

        expect(reworded.status).toBe(200);

        const cancelled = yield* server.sendJson("POST", "/api/item/edit/cancel?id=clip", {
          feedbackId: dropped.feedbackId,
        });

        expect(yield* jsonOf(cancelled)).toMatchObject({ doc: { feedback: { length: 3 } } });

        const running = yield* server.sendJson("POST", "/api/item/edit/reword?id=clip", {
          feedbackId: first.feedbackId,
          body: "Too late",
        });

        expect(running.status).toBe(400);

        const after = yield* endings(server, "clip", 3);

        yield* release;

        const firstTwo = yield* Queue.takeN(after, 2);

        expect(firstTwo).toEqual(["done", "error"]);
        expect(yield* jsonOf(yield* server.send("/api/item?id=clip"))).toMatchObject({
          running: false,
          doc: {
            feedback: [
              { run: { status: "done" } },
              { run: { status: "failed" } },
              { body: "Third, louder", waiting: "claude" },
            ],
          },
        });

        const continued = yield* server.send("/api/item/edit/continue?id=clip", {
          method: "POST",
        });

        expect(yield* jsonOf(continued)).toEqual({ ok: true });
        expect([...firstTwo, yield* Queue.take(after)]).toEqual(["done", "error", "done"]);
        expect(yield* asked).toEqual(["First", "Second. This one fails", "Third, louder"]);

        const idle = yield* server.send("/api/item/edit/continue?id=clip", { method: "POST" });

        expect(idle.status).toBe(400);
      }),
  );

  it.live("a follow-up switching models waits to run with its own model and effort", () =>
    Effect.gen(function* () {
      const { release } = yield* fakeClaude;
      const server = yield* boardServer();

      yield* server.sendJson("POST", "/api/items", { title: "Clip" });

      const refused = yield* server.sendJson("POST", "/api/item/edit?id=clip", {
        agent: "claude",
        body: "Sneaky",
        model: "--dangerously-skip-permissions",
      });

      expect(refused.status).toBe(400);

      const first = yield* ask(server, "First", { model: "sonnet" });

      expect(first.item).toMatchObject({
        running: true,
        active: { agent: "claude", model: "sonnet" },
      });

      const second = yield* ask(server, "Second", {
        delivery: "steer",
        model: "opus",
        effort: "high",
      });

      expect(second.item).toMatchObject({
        doc: {
          feedback: [{ body: "First" }, { waiting: "claude", model: "opus", effort: "high" }],
        },
      });

      const { events } = yield* server.runs.subscribe("clip");

      const starts = yield* events.pipe(
        Stream.filter((event) => event.type === "start"),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );

      const after = yield* endings(server, "clip", 2);

      yield* release;

      expect(yield* Queue.takeN(after, 2)).toEqual(["done", "done"]);
      expect(yield* Fiber.join(starts)).toMatchObject([
        { subject: first.feedbackId, model: "sonnet" },
        { subject: second.feedbackId, model: "opus", effort: "high" },
      ]);
      expect(yield* flagged("--model")).toEqual(["sonnet", "opus"]);
      expect(yield* flagged("--effort")).toEqual([undefined, "high"]);

      const item = yield* jsonOf(yield* server.send("/api/item?id=clip"));

      expect(item).toMatchObject({
        doc: {
          feedback: [
            { id: first.feedbackId, run: { model: "sonnet", status: "done" } },
            { id: second.feedbackId, run: { model: "opus", effort: "high", status: "done" } },
          ],
        },
      });

      const { doc } = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ doc: Schema.Struct({ feedback: Schema.Array(Feedback) }) }),
      )(item);

      const waited = doc.feedback[1];

      expect([waited?.waiting, waited?.model, waited?.effort]).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
    }),
  );

  it.live(
    "a cut-scoped request sent to steer waits as its own request with its validated shot",
    () =>
      Effect.gen(function* () {
        const { release } = yield* fakeClaude;
        const server = yield* boardServer();
        const item = yield* createItem({ title: "Clip" });

        const production = yield* addFeedback(item.id, {
          body: "Produce",
          creative: {
            kind: "produce",
            base: "v1",
            row: "main",
            plan: {
              title: "Harbor",
              why: "Quiet",
              shots: [
                { id: "open", seconds: 2, sketch: "", visual: "Pier", line: "", purpose: "Open" },
                {
                  id: "leave",
                  seconds: 2,
                  sketch: "",
                  visual: "Boat",
                  line: "Go",
                  purpose: "Leave",
                },
              ],
            },
          },
        });

        const first = yield* ask(server, "First");
        const cut = { production: production.feedback.id, shot: "leave", number: 6 };

        const steered = yield* server.sendJson("POST", "/api/item/edit?id=clip", {
          agent: "claude",
          body: "Warm the boat",
          delivery: "steer",
          shot: cut,
        });

        expect(steered.status).toBe(200);

        const queued = yield* decodedOf(
          Schema.Struct({
            feedbackId: Schema.String,
            steered: Schema.optional(Schema.Boolean),
            item: Schema.Unknown,
          }),
          steered,
        );

        expect(queued.steered).toBeUndefined();
        expect(queued.feedbackId).not.toBe(first.feedbackId);

        const stored = yield* getItem(item.id);
        const queuedFeedback = stored.doc.feedback.at(-1);

        expect(queuedFeedback?.shot).toEqual({ ...cut, number: 2 });
        expect(queuedFeedback?.waiting).toBe("claude");

        const rejected = yield* server.sendJson("POST", "/api/item/edit?id=clip", {
          agent: "claude",
          body: "Warm the gone cut",
          delivery: "steer",
          shot: { production: production.feedback.id, shot: "gone", number: 1 },
        });

        expect(rejected.status).toBe(400);
        expect((yield* getItem(item.id)).doc.feedback).toHaveLength(3);

        const after = yield* endings(server, item.id, 2);

        yield* release;
        expect(yield* Queue.takeN(after, 2)).toEqual(["done", "done"]);
      }),
  );
});
