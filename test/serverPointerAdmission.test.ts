import { describe, expect } from "bun:test";

import { Effect, Fiber, Layer, Option, Queue, Ref, Schema, Stream } from "effect";

import { acceptEdit, steerEdit } from "../src/core/editAccept.ts";
import { fileKey } from "../src/core/fileName.ts";
import { addFeedback, createItem, getItem, updateItem } from "../src/core/items.ts";
import { ProductionCopy } from "../src/core/planningProduction.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { Feedback } from "../src/core/schema.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { ask, asked, ended, endings, fakeClaude } from "./fakeAgent.ts";
import { openBoard } from "./filmRowFixtures.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Pointer admission"), fakeAgents));

const pointer = (id: string, created?: string) => ({
  kind: "item" as const,
  item: created === undefined ? { id } : { id, created },
});

const Receipt = Schema.Struct({
  feedbackId: Schema.String,
  sent: Schema.String,
  steered: Schema.optional(Schema.Boolean),
  warnings: Schema.Array(Schema.String),
  item: Schema.Struct({ doc: Schema.Struct({ feedback: Schema.Array(Feedback) }) }),
});

const Summaries = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    status: Schema.String,
    created: Schema.optional(Schema.String),
  }),
);

const serverOver = (ws: WorkspaceService) =>
  boardServer().pipe(Effect.provideService(Workspace, ws));

describe("attached videos over HTTP", () => {
  it.live("comments and edit requests keep each video once, its title, and the files", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const server = yield* boardServer();
      const clip = yield* createItem({ title: "Clip" });
      const source = yield* createItem({ title: "Source" });

      yield* ws.writeText(`${clip.dir}/references/look.png`, "png");

      const body = {
        body: "Match this",
        attachments: ["references/look.png"],
        pointers: [pointer(source.id), pointer(source.id, source.doc.created)],
      };

      const comment = yield* server.sendJson("POST", `/api/item/feedback?id=${clip.id}`, body);

      const edit = yield* server.sendJson("POST", `/api/item/edit?id=${clip.id}`, {
        ...body,
        agent: "queue",
      });

      expect([comment.status, edit.status]).toEqual([200, 200]);

      const stored = {
        attachments: ["references/look.png"],
        pointers: [pointer(source.id, source.doc.created)],
        pointerObservations: [{ id: source.id, title: "Source" }],
      };

      expect((yield* getItem(clip.id)).doc.feedback).toMatchObject([stored, stored]);
    }),
  );

  it.live("a request whose videos can't be attached is refused and changes nothing", () =>
    Effect.gen(function* () {
      const server = yield* boardServer();
      const clip = yield* createItem({ title: "비디오" });
      const source = yield* createItem({ title: "Source" });
      const id = encodeURIComponent(clip.id);

      const others = yield* Effect.forEach(["A", "B", "C", "D", "E"], (title) =>
        createItem({ title }),
      );

      const before = (yield* getItem(clip.id)).doc;
      const decomposed = clip.id.normalize("NFD");
      // macOS opens a folder by either Unicode form of its name; Linux only by the stored one.
      const aliased = yield* (yield* Workspace).exists(`items/${decomposed}/item.yaml`);

      const refused = [
        { status: 400, pointers: [pointer(clip.id)] },
        { status: aliased ? 400 : 404, pointers: [pointer(decomposed)] },
        { status: 400, pointers: [source, ...others].map((item) => pointer(item.id)) },
        { status: 400, pointers: [pointer(source.id, "a"), pointer(source.id, "b")] },
        { status: 404, pointers: [pointer("gone")] },
        { status: 409, pointers: [pointer(source.id, "2020-01-01T00:00:00.000Z")] },
      ];

      for (const { status, pointers } of refused) {
        const comment = yield* server.sendJson("POST", `/api/item/feedback?id=${id}`, {
          body: "Use these",
          pointers,
        });

        const edit = yield* server.sendJson("POST", `/api/item/edit?id=${id}`, {
          agent: "queue",
          body: "Use these",
          pointers,
        });

        expect([comment.status, edit.status]).toEqual([status, status]);
      }

      expect((yield* getItem(clip.id)).doc).toStrictEqual(before);
    }),
  );

  it.live("a video or its scene named in another case can't attach the video", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const server = yield* boardServer();
      const owner = yield* createItem({ title: "Owner" });
      const scene = `${owner.dir}/edits/scenes/abcdef12/1/item.yaml`;

      yield* ws.writeText(scene, "title: Scene 1\n");
      const before = [(yield* getItem(owner.id)).doc, yield* ws.readText(scene)];
      // macOS opens a folder by any case of its name; elsewhere OWNER is no item.
      const status = (yield* ws.exists("items/OWNER/item.yaml")) ? 400 : 404;

      for (const alias of ["OWNER", "OWNER/edits/scenes/abcdef12/1"]) {
        const comment = yield* server.sendJson("POST", `/api/item/feedback?id=${alias}`, {
          body: "Use this",
          pointers: [pointer(owner.id)],
        });

        const edit = yield* server.sendJson("POST", `/api/item/edit?id=${alias}`, {
          agent: "queue",
          body: "Use this",
          pointers: [pointer(owner.id)],
        });

        expect([alias, comment.status, edit.status]).toEqual([alias, status, status]);
      }

      expect([(yield* getItem(owner.id)).doc, yield* ws.readText(scene)]).toStrictEqual(before);
    }),
  );

  it.live("a planning request with a missing video leaves the newer draft uncommitted", () =>
    Effect.gen(function* () {
      const server = yield* boardServer();
      const { item, base, parent, plan } = yield* openBoard();

      yield* changePlanning(item.id, {
        kind: "draft",
        base,
        expected: null,
        value: { kind: "board", plan: { ...plan, title: "Next idea" } },
      });

      const response = yield* server.sendJson("POST", `/api/item/edit?id=${item.id}`, {
        agent: "queue",
        body: "Revise",
        creative: { kind: "board", base, parent },
        pointers: [pointer("gone")],
      });

      expect(response.status).toBe(404);
      const book = yield* readPlanning(yield* getItem(item.id));

      expect(book.versions).toHaveLength(1);
      expect(book.current).toBe(base);
      expect(book.drafts).toMatchObject([{ base, value: { plan: { title: "Next idea" } } }]);
    }),
  );

  it.live("a video replaced once its planning request is admitted is stored as admitted", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, base, parent, plan } = yield* openBoard();
      const source = yield* createItem({ title: "Source" });

      yield* changePlanning(item.id, {
        kind: "draft",
        base,
        expected: null,
        value: { kind: "board", plan: { ...plan, title: "Next idea" } },
      });

      const replace = yield* Effect.cached(
        ws.writeText(
          `${source.dir}/item.yaml`,
          "title: Replacement\ncreated: 2030-01-01T00:00:00.000Z\n",
        ),
      );

      const server = yield* serverOver({
        ...ws,
        writeText: (path, text) =>
          ws
            .writeText(path, text)
            .pipe(Effect.tap(() => (path === `${item.dir}/planning.json` ? replace : Effect.void))),
      });

      const response = yield* server.sendJson("POST", `/api/item/edit?id=${item.id}`, {
        agent: "queue",
        body: "Revise",
        creative: { kind: "board", base, parent },
        pointers: [pointer(source.id)],
      });

      expect(response.status).toBe(200);
      const stored = yield* getItem(item.id);

      expect((yield* readPlanning(stored)).versions).toHaveLength(2);
      expect(stored.doc.feedback.at(-1)).toMatchObject({
        pointers: [pointer(source.id, source.doc.created)],
        pointerObservations: [{ id: source.id, title: "Source" }],
      });
    }),
  );

  it.live("a video deleted once its edit request is admitted is stored as admitted", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const clip = yield* createItem({ title: "Clip" });
      const source = yield* createItem({ title: "Source" });
      const admitted = yield* Ref.make(false);

      const around = <A, E>(path: string, read: Effect.Effect<A, E>) =>
        Effect.gen(function* () {
          if (path === `${clip.dir}/item.yaml` && (yield* Ref.getAndSet(admitted, false)))
            yield* ws.remove(source.dir);
          const value = yield* read;

          if (path === `${source.dir}/item.yaml`) yield* Ref.set(admitted, true);

          return value;
        });

      const server = yield* serverOver({
        ...ws,
        readYaml: (path, schema) => around(path, ws.readYaml(path, schema)),
        readText: (path) => around(path, ws.readText(path)),
      });

      const response = yield* server.sendJson("POST", `/api/item/edit?id=${clip.id}`, {
        agent: "queue",
        body: "Use this",
        pointers: [pointer(source.id)],
      });

      expect(response.status).toBe(200);
      expect(yield* ws.exists(source.dir)).toBe(false);
      expect((yield* getItem(clip.id)).doc.feedback).toMatchObject([
        {
          pointers: [pointer(source.id, source.doc.created)],
          pointerObservations: [{ id: source.id, title: "Source" }],
        },
      ]);
    }),
  );

  it.live("a request with videos waits for the busy agent as its own request, never steering", () =>
    Effect.gen(function* () {
      const { release } = yield* fakeClaude;
      const server = yield* boardServer();

      yield* server.sendJson("POST", "/api/items", { title: "Clip" });
      const source = yield* createItem({ title: "Source" });
      const first = yield* ask(server, "First");

      const response = yield* server.sendJson("POST", "/api/item/edit?id=clip", {
        agent: "claude",
        body: "Use this",
        delivery: "steer",
        pointers: [pointer(source.id)],
      });

      const second = yield* decodedOf(Receipt, response);

      expect(second.sent).toBe("claude");
      expect(second.steered).toBeUndefined();
      expect(second.warnings).toEqual([]);
      expect(second.item.doc.feedback).toMatchObject([
        { id: first.feedbackId },
        {
          id: second.feedbackId,
          waiting: "claude",
          pointers: [pointer(source.id, source.doc.created)],
        },
      ]);
      expect(second.item.doc.feedback[0]?.followUps).toBeUndefined();

      const { events } = yield* server.runs.subscribe("clip");

      const followUps = yield* events.pipe(
        Stream.takeUntil(ended),
        Stream.filter((event) => event.type === "follow-up"),
        Stream.runCollect,
        Effect.forkScoped,
      );

      const after = yield* endings(server, "clip", 2);

      yield* release;

      expect(yield* Queue.takeN(after, 2)).toEqual(["done", "done"]);
      expect(yield* Fiber.join(followUps)).toEqual([]);
      expect(yield* asked).toEqual(["First", "Use this"]);
    }),
  );

  it.live("the core steer path sends a request with videos to no run and saves nothing", () =>
    Effect.gen(function* () {
      const clip = yield* createItem({ title: "Clip" });
      const source = yield* createItem({ title: "Source" });
      const { feedback } = yield* addFeedback(clip.id, { body: "Change it" });
      const before = (yield* getItem(clip.id)).doc;
      const sent = yield* Ref.make(0);

      const steered = yield* steerEdit(
        clip.id,
        feedback.id,
        { body: "Use this", pointers: [pointer(source.id)] },
        () =>
          Effect.as(
            Ref.update(sent, (count) => count + 1),
            true,
          ),
      );

      expect(Option.isNone(steered)).toBe(true);
      expect(yield* Ref.get(sent)).toBe(0);
      expect((yield* getItem(clip.id)).doc).toStrictEqual(before);
    }),
  );

  it.live("a repeated request key returns the first request after its video is deleted", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { release } = yield* fakeClaude;
      const server = yield* boardServer();

      yield* server.sendJson("POST", "/api/items", { title: "Clip" });
      const source = yield* createItem({ title: "Source" });

      const edit = {
        agent: "claude",
        body: "First",
        requestKey: "edit-with-video",
        pointers: [pointer(source.id)],
      };

      const comment = {
        body: "Note",
        requestKey: "note-with-video",
        pointers: [pointer(source.id)],
      };

      const send = (path: string, body: typeof edit | typeof comment) =>
        server.sendJson("POST", `/api/item/${path}?id=clip`, body);

      const sent = yield* decodedOf(Receipt, yield* send("edit", edit));

      expect((yield* send("feedback", comment)).status).toBe(200);
      yield* ws.remove(source.dir);

      const again = yield* send("edit", edit);
      const noted = yield* send("feedback", comment);

      expect([again.status, noted.status]).toEqual([200, 200]);
      expect((yield* decodedOf(Receipt, again)).feedbackId).toBe(sent.feedbackId);

      const kept = [pointer(source.id, source.doc.created)];

      expect((yield* getItem("clip")).doc.feedback).toMatchObject([
        { id: sent.feedbackId, requestKey: edit.requestKey, pointers: kept },
        { requestKey: comment.requestKey, pointers: kept },
      ]);

      const after = yield* endings(server, "clip", 1);

      yield* release;
      expect(yield* Queue.take(after)).toBe("done");
      expect(yield* asked).toEqual(["First"]);
    }),
  );

  it.live("the production copy saved in history keeps the attached videos", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, base, parent, plan } = yield* openBoard();
      const source = yield* createItem({ title: "Source" });

      const { feedback } = yield* acceptEdit(item.id, {
        body: "Produce",
        creative: { kind: "produce", parent, base, plan },
        pointers: [pointer(source.id)],
      });

      const text = yield* ws.readText(`${item.dir}/history/planning/${fileKey(feedback.id)}.json`);
      const copy = yield* Schema.decodeEffect(Schema.fromJsonString(ProductionCopy))(text);

      expect(copy.pointers).toStrictEqual([pointer(source.id, source.doc.created)]);
    }),
  );

  it.live("the item list gives finished and archived videos their creation time", () =>
    Effect.gen(function* () {
      const server = yield* boardServer();
      const done = yield* createItem({ title: "Done" });
      const archived = yield* createItem({ title: "Archived" });

      yield* updateItem(done.id, { status: "done" });
      yield* updateItem(archived.id, { status: "archived" });

      expect(yield* decodedOf(Summaries, yield* server.send("/api/items"))).toEqual([
        { id: archived.id, status: "archived", created: archived.doc.created },
        { id: done.id, status: "done", created: done.doc.created },
      ]);
    }),
  );
});
