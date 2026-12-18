import { expect, test } from "bun:test";
import { join } from "node:path";

import {
  Context,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Ref,
  Schema,
  Stream,
} from "effect";

import { editRuns, type RunInput, RunRegistry, runEdit } from "../src/core/agentRun.ts";
import type { Composition } from "../src/core/composition.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import { addFeedback, createItem, getItem, mutateItem, updateFeedback } from "../src/core/items.ts";
import { makeRunRegistry, type Runs } from "../src/core/runRegistry.ts";
import { Workspace } from "../src/core/workspace.ts";
import { sendEdit } from "../src/server/dispatch.ts";
import { testEffect } from "./effect.ts";
import { type BoardServer, boardServer, decodedOf, jsonOf } from "./routeSupport.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const base = Layer.merge(tempWorkspace("Dispatch"), fakeAgents);

const it = testEffect(base);

const withMaterial = testEffect(EditMaterial.layer.pipe(Layer.provideMerge(base)));

const withFfmpeg: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const EditContextFields = Schema.Struct({
  revision: Schema.optionalKey(Schema.String),
  anchor: Schema.optionalKey(Schema.Unknown),
  preparing: Schema.optionalKey(Schema.Boolean),
  before: Schema.optionalKey(Schema.String),
  clip: Schema.optionalKey(Schema.String),
  frame: Schema.optionalKey(Schema.String),
  warnings: Schema.optionalKey(Schema.Array(Schema.String)),
});

const RequestFields = Schema.Struct({
  id: Schema.String,
  baseline: Schema.optionalKey(Schema.String),
  body: Schema.optionalKey(Schema.String),
  waiting: Schema.optionalKey(Schema.String),
  context: Schema.optionalKey(EditContextFields),
  run: Schema.optionalKey(Schema.Unknown),
  followUps: Schema.optionalKey(Schema.Array(Schema.Unknown)),
});

const DetailedItem = Schema.Struct({
  doc: Schema.Struct({ feedback: Schema.Array(RequestFields) }),
});

const Receipt = Schema.Struct({
  item: DetailedItem,
  feedbackId: Schema.String,
  sent: Schema.String,
  steered: Schema.optionalKey(Schema.Boolean),
  warnings: Schema.Array(Schema.String),
});

const MISSED_STEER =
  "The agent finished before your message reached it, so it went as a new request.";

const RUN_TOOK_ITEM = "Another run took this item first; the request is waiting in line.";

function film(size = 18): Composition {
  return {
    version: 1,
    output: "[9x16] Test.mp4",
    width: 144,
    height: 256,
    fps: { num: 30, den: 1 },
    scenes: [
      { id: "opening", frames: 360, background: "#221122", layers: [] },
      {
        id: "middle",
        frames: 90,
        background: "#101010",
        layers: [
          { id: "title", kind: "text", text: "컷팩", color: "#ffffff", size, x: 72, y: 140 - size },
        ],
      },
      { id: "close", frames: 450, background: "#221122", layers: [] },
    ],
  };
}

const realMaterial = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const context = yield* Layer.buildWithScope(EditMaterial.layer, scope);

  return Context.get(context, EditMaterial);
});

const readRequest = (server: BoardServer, id: string, feedbackId: string) =>
  Effect.gen(function* () {
    const item = yield* decodedOf(DetailedItem, yield* server.send(`/api/item?id=${id}`));

    return item.doc.feedback.find((f) => f.id === feedbackId);
  });

withFfmpeg(
  "accepts a request without waiting for its material",
  () =>
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const real = yield* realMaterial;
      const release = yield* Deferred.make<void>();

      const material = EditMaterial.of({
        prepare: (id, feedbackId, live) =>
          Effect.forkIn(
            Effect.andThen(Deferred.await(release), real.prepare(id, feedbackId, live)),
            scope,
          ).pipe(Effect.asVoid),
        ready: (id, feedbackId) => real.ready(id, feedbackId),
        resume: real.resume,
      });

      const server = yield* boardServer({ material: Layer.succeed(EditMaterial, material) });
      const item = yield* createItem({ title: "Film" });

      yield* saveFilm(item, film(), undefined);

      const response = yield* server.sendJson("POST", `/api/item/edit?id=${item.id}`, {
        agent: "queue",
        body: "Make the title bigger",
        timecode: 1,
        end: 2,
      });

      expect(response.status).toBe(200);

      const receipt = yield* decodedOf(Receipt, response);
      const request = receipt.item.doc.feedback.find((f) => f.id === receipt.feedbackId);

      expect(request?.context).toMatchObject({
        revision: expect.any(String),
        anchor: expect.anything(),
        preparing: true,
      });
      expect(request?.context?.clip).toBeUndefined();
      expect(request?.context?.frame).toBeUndefined();

      yield* Deferred.succeed(release, undefined);
      yield* real.ready(item.id, receipt.feedbackId);

      const current = yield* readRequest(server, item.id, receipt.feedbackId);

      expect(current?.context).toMatchObject({
        clip: expect.any(String),
        frame: expect.any(String),
      });
      expect(current?.context?.preparing).not.toBe(true);
    }),
  30_000,
);

it.live("keeps a request waiting when another run takes the item during its start", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;
    const fs = yield* FileSystem.FileSystem;
    const real = yield* realMaterial;
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();

    yield* fakes.bin(
      "claude",
      `head -n 1 >/dev/null
echo '{"type":"system","subtype":"init","session_id":"sess-1"}'
while [ ! -f "${fakes.dir}/release" ]; do sleep 0.02; done
echo '{"type":"result","subtype":"success","session_id":"sess-1","result":"Done."}'
`,
    );

    const material = EditMaterial.of({
      prepare: (id, feedbackId, live) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          yield* real.prepare(id, feedbackId, live);
        }),
      ready: (id, feedbackId) => real.ready(id, feedbackId),
      resume: real.resume,
    });

    const server = yield* boardServer({ material: Layer.succeed(EditMaterial, material) });
    const item = yield* createItem({ title: "Clip" });
    const first = yield* addFeedback(item.id, { body: "First" });

    const pending = yield* Effect.forkChild(
      server.sendJson("POST", `/api/item/edit?id=${item.id}`, {
        agent: "claude",
        body: "Second",
      }),
    );

    yield* Deferred.await(started).pipe(
      Effect.timeoutOrElse({
        duration: "1 second",
        orElse: () => Effect.die("Preparing the request did not start"),
      }),
    );
    yield* server.runs.start({ itemId: item.id, feedbackId: first.feedback.id, agent: "claude" });
    yield* Deferred.succeed(release, undefined);

    const response = yield* Fiber.join(pending);

    expect(response.status).toBe(200);

    const receipt = yield* decodedOf(Receipt, response);
    const request = receipt.item.doc.feedback.find((f) => f.id === receipt.feedbackId);

    expect(receipt.sent).toBe("claude");
    expect(receipt.steered).toBeUndefined();
    expect(receipt.warnings).toContain(RUN_TOOK_ITEM);
    expect(request).toMatchObject({ body: "Second", waiting: "claude" });
    expect(request?.run).toBeUndefined();

    yield* fs.writeFileString(join(fakes.dir, "release"), "");
  }),
);

it.live(
  "records a manual request with its baseline and preparing context when the CLI is missing",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const fs = yield* FileSystem.FileSystem;
      const server = yield* boardServer();
      const item = yield* createItem({ title: "Manual" });

      yield* fs.writeFileString(join(ws.root, item.dir, "take.mp4"), "first");

      const response = yield* server.sendJson("POST", `/api/item/edit?id=${item.id}`, {
        agent: "claude",
        body: "Change it",
        media: "take.mp4",
        timecode: 1,
        end: 2,
      });

      expect(response.status).toBe(200);

      const receipt = yield* decodedOf(Receipt, response);
      const request = receipt.item.doc.feedback.find((f) => f.id === receipt.feedbackId);
      const before = `edits/${receipt.feedbackId}/before.mp4`;

      expect(receipt.sent).toBe("queue");
      expect(receipt.warnings).toContain(
        "claude CLI not found on PATH; the request is queued instead",
      );
      expect(request).toMatchObject({ body: "Change it" });
      expect(request?.waiting).toBeUndefined();
      expect(request?.run).toBeUndefined();
      expect(request?.baseline).toEqual(expect.any(String));
      expect(request?.context).toMatchObject({ before, preparing: true });
      expect(yield* fs.readFileString(join(ws.root, item.dir, before))).toBe("first");
    }),
);

withMaterial.live("records a request whose steer is no longer taken as a new request", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;

    yield* fakes.bin(
      "claude",
      `head -n 1 >/dev/null
echo '{"type":"system","subtype":"init","session_id":"sess-1"}'
echo '{"type":"result","subtype":"success","session_id":"sess-1","result":"Done."}'
`,
    );

    const item = yield* createItem({ title: "Clip" });
    const first = yield* addFeedback(item.id, { body: "First" });
    const registry = yield* makeRunRegistry(editRuns(runEdit(undefined)));
    const calls = yield* Ref.make(0);

    const runs: Runs<RunInput> = {
      ...registry,
      active: () =>
        Effect.map(
          Ref.updateAndGet(calls, (n) => n + 1),
          (n) =>
            n === 1
              ? Option.some({
                  input: {
                    itemId: item.id,
                    feedbackId: first.feedback.id,
                    agent: "claude" as const,
                  },
                  steer: () => Effect.succeed(false),
                })
              : Option.none(),
        ),
    };

    const sent = yield* sendEdit(item.id, { body: "Second" }, "claude", {}, "steer").pipe(
      Effect.provideService(RunRegistry, runs),
    );

    const { events } = yield* registry.subscribe(item.id);

    const ended = yield* events.pipe(
      Stream.filter((event) => event.type === "done" || event.type === "error"),
      Stream.take(1),
      Stream.runCollect,
    );

    const disk = yield* getItem(item.id);
    const { feedback } = sent.requested;
    const onDisk = disk.doc.feedback.find((f) => f.id === feedback.id);

    expect(ended.map((event) => event.type)).toEqual(["done"]);
    expect(feedback).toMatchObject({ body: "Second" });
    expect(feedback.waiting).toBeUndefined();
    expect(sent.dispatched.steered).toBeUndefined();
    expect(sent.dispatched.sent).toBe("claude");
    expect(sent.dispatched.warnings).toContain(MISSED_STEER);
    expect(sent.requested.item.doc.feedback).toHaveLength(2);
    expect(disk.doc.feedback).toHaveLength(2);
    expect(disk.doc.feedback.filter((f) => f.id === feedback.id)).toHaveLength(1);
    expect(onDisk).toMatchObject({ body: "Second", run: { status: "done" } });
    expect(onDisk?.waiting).toBeUndefined();
  }),
);

it.live("refuses to run a request that is not open", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;

    yield* fakes.bin(
      "claude",
      `head -n 1 >/dev/null
echo '{"type":"result","subtype":"success","session_id":"sess-1","result":"Done."}'
`,
    );

    const server = yield* boardServer();
    const item = yield* createItem({ title: "Clip" });
    const { feedback } = yield* addFeedback(item.id, { body: "Old" });

    const resolved = yield* server.sendJson("POST", `/api/item/feedback/resolve?id=${item.id}`, {
      feedbackId: feedback.id,
    });

    expect(resolved.status).toBe(200);

    const response = yield* server.sendJson("POST", `/api/item/edit/run?id=${item.id}`, {
      feedbackId: feedback.id,
      agent: "claude",
    });

    expect(response.status).toBe(400);
    expect(yield* jsonOf(response)).toEqual({ error: "Only an open request can run" });
  }),
);

it.live("starts a retry only when its previous run's host is gone", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;

    yield* fakes.bin("claude", "exit 0\n");

    const item = yield* createItem({ title: "Clip" });
    const live = yield* addFeedback(item.id, { body: "Live" });
    const dead = yield* addFeedback(item.id, { body: "Dead" });
    const deadPid = Bun.spawnSync(["true"]).pid;

    if (deadPid === undefined) return yield* Effect.die("The child process reported no pid");

    const markRunning = (feedbackId: string, host: number, owned: boolean) =>
      mutateItem(item.id, (doc) =>
        updateFeedback(doc, item.id, feedbackId, (entry) => ({
          ...entry,
          run: {
            agent: "claude",
            status: "running",
            startedAt: "2026-01-01T00:00:00.000Z",
            host,
            id: `${feedbackId}-run`,
            owned,
          },
        })),
      );

    yield* markRunning(live.feedback.id, process.pid, false);
    yield* markRunning(dead.feedback.id, deadPid, true);

    const registry = yield* makeRunRegistry<RunInput, never>({
      key: (input) => input.itemId,
      subject: (input) => input.feedbackId,
      busy: "An agent is already working on this item",
      runner: () => Effect.never,
    });

    const starts = yield* Ref.make(0);

    const runs: Runs<RunInput> = {
      ...registry,
      start: () => Ref.update(starts, (count) => count + 1),
    };

    const server = yield* boardServer({ runs: Layer.succeed(RunRegistry, runs) });

    const liveResponse = yield* server.sendJson("POST", `/api/item/edit/run?id=${item.id}`, {
      feedbackId: live.feedback.id,
      agent: "claude",
    });

    expect(liveResponse.status).toBe(409);
    expect(yield* jsonOf(liveResponse)).toEqual({
      error: "Another run is working on this request",
    });
    expect(yield* Ref.get(starts)).toBe(0);

    const deadResponse = yield* server.sendJson("POST", `/api/item/edit/run?id=${item.id}`, {
      feedbackId: dead.feedback.id,
      agent: "claude",
    });

    expect(deadResponse.status).toBe(200);
    expect(yield* Ref.get(starts)).toBe(1);
  }),
);

withFfmpeg(
  "gives the prompt after waiting for its material",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const real = yield* realMaterial;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const material = EditMaterial.of({
        prepare: (id, feedbackId, live) => real.prepare(id, feedbackId, live),
        ready: (id, feedbackId) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);

            return yield* real.ready(id, feedbackId);
          }),
        resume: real.resume,
      });

      const server = yield* boardServer({ material: Layer.succeed(EditMaterial, material) });
      const item = yield* createItem({ title: "Film" });

      yield* saveFilm(item, film(), undefined);

      const response = yield* server.sendJson("POST", `/api/item/edit?id=${item.id}`, {
        agent: "queue",
        body: "Make the title bigger",
        timecode: 1,
        end: 2,
      });

      const receipt = yield* decodedOf(Receipt, response);

      const pending = yield* Effect.forkChild(
        server.send(`/api/item/edit/prompt?id=${item.id}&feedbackId=${receipt.feedbackId}`),
      );

      yield* Deferred.await(started).pipe(
        Effect.timeoutOrElse({
          duration: "1 second",
          orElse: () => Effect.die("The prompt route did not wait for material.ready"),
        }),
      );

      const early = yield* Fiber.await(pending).pipe(Effect.timeoutOption("20 millis"));

      expect(Option.isNone(early)).toBe(true);

      yield* Deferred.succeed(release, undefined);

      const prompt = yield* decodedOf(
        Schema.Struct({ prompt: Schema.String }),
        yield* Fiber.join(pending),
      );

      const dir = join(ws.root, item.dir, "edits", receipt.feedbackId);

      expect(prompt.prompt).toContain(join(dir, "clip.mp4"));
      expect(prompt.prompt).toContain(join(dir, "frame.png"));
    }),
  30_000,
);
