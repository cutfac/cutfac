import { describe, expect } from "bun:test";

import { Effect, FileSystem, Layer, Option, Ref, Schema } from "effect";

import { type RunInput, RunRegistry } from "../src/core/agentRun.ts";
import { defineVideo } from "../src/core/composition.ts";
import { sourceFile } from "../src/core/compositionStore.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import { addFeedback, createItem, getItem, resolveFeedback } from "../src/core/items.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { makeRunRegistry, type Runs } from "../src/core/runRegistry.ts";
import { Workspace } from "../src/core/workspace.ts";
import { sendEdit } from "../src/server/dispatch.ts";
import { testEffect } from "./effect.ts";
import { openBoard, plainProduction } from "./filmRowFixtures.ts";
import { boardServer, decodedOf, jsonOf } from "./routeSupport.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const services = Layer.merge(tempWorkspace("Free count"), fakeAgents);

const it = testEffect(services);

const withMaterial = testEffect(EditMaterial.layer.pipe(Layer.provideMerge(services)));

const idleRuns = makeRunRegistry<RunInput, never>({
  key: (input) => input.itemId,
  subject: (input) => input.feedbackId,
  busy: "An agent is already working on this item",
  runner: () => Effect.never,
});

const Plan = Schema.Struct({ used: Schema.Finite });

const freeBoard = Effect.fnUntraced(function* (runs?: Runs<RunInput>) {
  const fs = yield* FileSystem.FileSystem;
  const data = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-app-data-" });

  const server = yield* boardServer({
    desktopData: data,
    ...(runs !== undefined && { runs: Layer.succeed(RunRegistry, runs) }),
  });

  const used = server.send("/api/plan").pipe(
    Effect.flatMap((response) => decodedOf(Plan, response)),
    Effect.map((plan) => plan.used),
  );

  const makeAll = Effect.forEach(["One", "Two", "Three"], (title) =>
    Effect.map(server.sendJson("POST", "/api/items", { title }), (response) => response.status),
  );

  return { ...server, used, makeAll };
});

const savedVersions = (id: string) =>
  getItem(id).pipe(
    Effect.flatMap(readPlanning),
    Effect.map((book) => book.versions.length),
  );

describe("the free version counts a video when a request on it is accepted", () => {
  it.live("an edit request refused as invalid leaves its video uncounted", () =>
    Effect.gen(function* () {
      const { send, sendJson, used } = yield* freeBoard();
      const clip = yield* createItem({ title: "Clip" });
      const path = `/api/item/edit?id=${clip.id}`;

      const refused = [
        yield* send(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{",
        }),
        yield* sendJson("POST", path, { agent: "nobody", body: "Change it" }),
        yield* sendJson("POST", path, {
          agent: "queue",
          body: "Use this",
          pointers: [{ kind: "item", item: { id: "gone" } }],
        }),
      ];

      expect(refused.map((response) => response.status)).toEqual([400, 400, 404]);
      expect(yield* used).toBe(0);

      const accepted = yield* sendJson("POST", path, { agent: "queue", body: "Change it" });

      expect(accepted.status).toBe(200);
      expect(yield* used).toBe(1);
    }),
  );

  it.live(
    "an edit request with no message, a missing attachment or a gone cut stays uncounted",
    () =>
      Effect.gen(function* () {
        const { sendJson, used } = yield* freeBoard();
        const { item, production } = yield* plainProduction();
        const path = `/api/item/edit?id=${item.id}`;
        const before = (yield* getItem(item.id)).doc;

        const refused = [
          yield* sendJson("POST", path, { agent: "queue", body: "   " }),
          yield* sendJson("POST", path, {
            agent: "queue",
            body: "Use this",
            attachments: ["references/gone.png"],
          }),
          yield* sendJson("POST", path, {
            agent: "queue",
            body: "Fix this cut",
            shot: { production: production.id, shot: "gone", number: 1 },
          }),
        ];

        expect(refused.map((response) => response.status)).toEqual([400, 404, 400]);
        expect((yield* getItem(item.id)).doc).toStrictEqual(before);
        expect(yield* used).toBe(0);
      }),
  );

  it.live("an edit request on a film with a missing source stays uncounted", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { sendJson, used } = yield* freeBoard();
      const clip = yield* createItem({ title: "Clip" });

      const film = defineVideo({
        version: 1,
        output: "Clip.mp4",
        width: 320,
        height: 180,
        fps: { num: 30, den: 1 },
        music: { src: "music.mp3" },
        scenes: [{ id: "open", frames: 30, background: "#000000", layers: [] }],
      });

      yield* ws.writeText(sourceFile(clip), JSON.stringify(film));

      const refused = yield* sendJson("POST", `/api/item/edit?id=${clip.id}`, {
        agent: "queue",
        body: "Make it brighter",
      });

      expect(refused.status).toBe(400);
      expect(yield* jsonOf(refused)).toEqual({ error: expect.stringContaining("music.mp3") });
      expect(yield* used).toBe(0);
    }),
  );

  it.live(
    "at the limit, an invalid request gets its own error, a valid one 402, and neither writes",
    () =>
      Effect.gen(function* () {
        const { sendJson, used, makeAll } = yield* freeBoard();

        expect(yield* makeAll).toEqual([200, 200, 200]);

        const clip = yield* createItem({ title: "Clip" });
        const path = `/api/item/edit?id=${clip.id}`;
        const before = (yield* getItem(clip.id)).doc;

        const answered = [
          yield* sendJson("POST", path, { agent: "queue", body: "  " }),
          yield* sendJson("POST", path, {
            agent: "queue",
            body: "Use this",
            pointers: [{ kind: "item", item: { id: "gone" } }],
          }),
          yield* sendJson("POST", path, { agent: "queue", body: "Change it" }),
        ];

        expect(answered.map((response) => response.status)).toEqual([400, 404, 402]);
        expect((yield* getItem(clip.id)).doc).toStrictEqual(before);
        expect(yield* used).toBe(3);
      }),
  );

  it.live(
    "at the limit, a planning request with no message gets 400, a valid one 402, and its draft stays unsaved",
    () =>
      Effect.gen(function* () {
        const { sendJson, used, makeAll } = yield* freeBoard();

        expect(yield* makeAll).toEqual([200, 200, 200]);

        const { item, base, parent, plan } = yield* openBoard();
        const path = `/api/item/edit?id=${item.id}`;

        yield* changePlanning(item.id, {
          kind: "draft",
          base,
          expected: null,
          value: { kind: "board", plan: { ...plan, title: "Next idea" } },
        });

        const before = (yield* getItem(item.id)).doc;
        const creative = { kind: "board", base, parent };

        const answered = [
          yield* sendJson("POST", path, { agent: "queue", body: " ", creative }),
          yield* sendJson("POST", path, { agent: "queue", body: "Revise", creative }),
        ];

        expect(answered.map((response) => response.status)).toEqual([400, 402]);
        expect(yield* savedVersions(item.id)).toBe(1);
        expect((yield* getItem(item.id)).doc).toStrictEqual(before);
        expect(yield* used).toBe(3);
      }),
  );

  it.live(
    "running a closed request, or one on an item an agent is working on, stays uncounted",
    () =>
      Effect.gen(function* () {
        const fakes = yield* FakeAgentDir;

        yield* fakes.bin("claude", "exit 0\n");

        const runs = yield* idleRuns;
        const { sendJson, used } = yield* freeBoard(runs);
        const clip = yield* createItem({ title: "Clip" });
        const closed = yield* addFeedback(clip.id, { body: "Done already" });
        const working = yield* addFeedback(clip.id, { body: "In progress" });
        const waiting = yield* addFeedback(clip.id, { body: "Next" });
        const path = `/api/item/edit/run?id=${clip.id}`;

        yield* resolveFeedback(clip.id, closed.feedback.id, "Done");
        yield* runs.start({ itemId: clip.id, feedbackId: working.feedback.id, agent: "claude" });

        const refused = [
          yield* sendJson("POST", path, { feedbackId: closed.feedback.id, agent: "claude" }),
          yield* sendJson("POST", path, { feedbackId: waiting.feedback.id, agent: "claude" }),
        ];

        expect(refused.map((response) => response.status)).toEqual([400, 409]);
        expect(yield* jsonOf(refused[1]!)).toEqual({
          error: "An agent is already working on this item",
        });
        expect(yield* used).toBe(0);
      }),
  );
});

withMaterial.live("a steer the run missed goes on as a new request, authorized once", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;

    yield* fakes.bin("claude", "exit 0\n");

    const item = yield* createItem({ title: "Clip" });
    const first = yield* addFeedback(item.id, { body: "First" });
    const registry = yield* idleRuns;
    const asked = yield* Ref.make(false);
    const authorized = yield* Ref.make(0);
    const live = { itemId: item.id, feedbackId: first.feedback.id, agent: "claude" as const };

    const runs: Runs<RunInput> = {
      ...registry,
      active: () =>
        Effect.map(Ref.getAndSet(asked, true), (again) =>
          again ? Option.none() : Option.some({ input: live, steer: () => Effect.succeed(false) }),
        ),
    };

    const sent = yield* sendEdit(
      item.id,
      { body: "Second" },
      "claude",
      {},
      "steer",
      Ref.update(authorized, (count) => count + 1),
    ).pipe(Effect.provideService(RunRegistry, runs));

    expect(sent.dispatched.steered).toBeUndefined();
    expect(sent.requested.feedback).toMatchObject({ body: "Second" });
    expect(yield* Ref.get(authorized)).toBe(1);
  }),
);
