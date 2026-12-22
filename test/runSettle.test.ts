import { describe, expect } from "bun:test";

import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Ref } from "effect";

import { runEdit } from "../src/core/agentRun.ts";
import { refuse } from "../src/core/approval.ts";
import { type Composition, defineVideo } from "../src/core/composition.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import { pickVariant, requestEdit } from "../src/core/edits.ts";
import { baselineMillis } from "../src/core/editSnapshots.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { createItem, findFeedback, getItem } from "../src/core/items.ts";
import { settleInterruptedRuns } from "../src/core/runRecovery.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardRun, changeFeedback } from "./mcpGuardSupport.ts";
import { gate as pause } from "./pointerPartSupport.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Settle feedback"), fakeAgents));

const DONE = `head -n 1 >/dev/null
echo '{"type":"result","subtype":"success","session_id":"s1","result":"Done."}'
`;

const waitingMaterial = (gate: Deferred.Deferred<void>, entered: Deferred.Deferred<void>) =>
  EditMaterial.of({
    prepare: () => Effect.void,
    ready: () =>
      Effect.gen(function* () {
        yield* Deferred.succeed(entered, undefined);
        yield* Deferred.await(gate);

        return [];
      }),
    resume: Effect.void,
  });

const styleFrame = {
  width: 180,
  height: 320,
  background: "#101943",
  layers: [
    {
      kind: "image" as const,
      id: "orb",
      x: 90,
      y: 160,
      width: 90,
      height: 90,
      src: `history/compositions/assets/${"a".repeat(64)}.png`,
    },
  ],
};

const shot = {
  id: "shot-5",
  seconds: 3,
  sketch: "",
  visual: "Round bread",
  line: "",
  purpose: "Rise",
};

const framedPlan = {
  title: "Bread",
  why: "It rises",
  shots: [{ ...shot, frame: styleFrame }],
};

const plainPlan = {
  title: "Bread",
  why: "It rises",
  shots: [shot],
};

const cut = (orbSize: number): Composition =>
  defineVideo({
    version: 1,
    output: "cut.mp4",
    width: 180,
    height: 320,
    fps: { num: 30, den: 1 },
    scenes: [
      {
        id: "shot-5",
        frames: 90,
        background: "#101943",
        layers: [
          {
            kind: "box",
            id: "orb",
            x: 90,
            y: 160,
            width: orbSize,
            height: 90,
            color: "#ffcc00",
          },
        ],
      },
    ],
  });

const produce = (plan: typeof framedPlan | typeof plainPlan) =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Bread" });

    yield* saveFilm(item, cut(90), undefined);

    const { feedback } = yield* requestEdit(item.id, {
      body: "Produce the bread",
      creative: { kind: "produce", plan },
    });

    return { item, feedback };
  });

const runWithWork = <E, R>(itemId: string, feedbackId: string, work: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const entered = yield* Deferred.make<void>();

    const run = yield* Effect.forkChild(
      runEdit(undefined)({ itemId, feedbackId, agent: "claude" }, () => Effect.void, refuse).pipe(
        Effect.provideService(EditMaterial, waitingMaterial(gate, entered)),
      ),
    );

    yield* Deferred.await(entered);
    yield* work;
    yield* Deferred.succeed(gate, undefined);
    yield* Fiber.join(run);
  });

const runSavingFilm = (itemId: string, feedbackId: string) =>
  runWithWork(
    itemId,
    feedbackId,
    Effect.gen(function* () {
      const item = yield* getItem(itemId);
      const live = Option.getOrThrow(yield* liveComposition(item));

      yield* saveFilm(item, cut(140), live.revision);
    }),
  );

describe("settling a request the agent forgot to resolve", () => {
  it.live(
    "recovery leaves a replacement run and its film untouched after waiting for the film lock",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const { item, feedback } = yield* produce(plainPlan);
        const base = Option.getOrThrow(yield* liveComposition(item));
        const revision = yield* saveFilm(item, cut(140), base.revision);
        yield* saveVariant(item.id, feedback.id, "Agent", undefined, revision);
        yield* changeFeedback(item.id, feedback.id, (entry) => ({
          ...entry,
          run: boardRun("gone"),
        }));
        const recovering = yield* pause();

        const recovery = yield* Effect.forkChild(
          settleInterruptedRuns(() => Effect.succeed(false)).pipe(
            Effect.provideService(Workspace, {
              ...ws,
              exclusive: (key, effect) =>
                Effect.andThen(
                  key.startsWith("composition:") ? recovering.hold : Effect.void,
                  ws.exclusive(key, effect),
                ),
            }),
          ),
        );

        yield* recovering.reached;

        const next = yield* changeFeedback(item.id, feedback.id, (entry) => ({
          ...entry,
          run: boardRun("replacement"),
        }));

        yield* recovering.release;

        expect(yield* Fiber.join(recovery)).toBe(0);
        expect(Option.getOrThrow(yield* liveComposition(item)).revision).toBe(revision);
        expect((yield* getItem(item.id)).revision).toBe(next.revision);
      }),
  );

  it.live("a stop while preparing material cannot end a replacement run", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, feedback } = yield* produce(plainPlan);
      const preparing = yield* Deferred.make<void>();
      const waiting = yield* Deferred.make<void>();
      const stopping = yield* pause();

      const run = yield* Effect.forkChild(
        runEdit(undefined)(
          { itemId: item.id, feedbackId: feedback.id, agent: "claude" },
          () => Effect.void,
          refuse,
        ).pipe(
          Effect.provideService(EditMaterial, waitingMaterial(waiting, preparing)),
          Effect.provideService(Workspace, {
            ...ws,
            exclusive: (key, effect) =>
              Effect.andThen(
                Effect.flatMap(Deferred.isDone(preparing), (ready) =>
                  ready && key.startsWith("item:") ? stopping.hold : Effect.void,
                ),
                ws.exclusive(key, effect),
              ),
          }),
        ),
      );

      yield* Deferred.await(preparing);
      const stopped = yield* Effect.forkChild(Fiber.interrupt(run));
      yield* stopping.reached;
      const replacement = boardRun("replacement");
      yield* changeFeedback(item.id, feedback.id, (entry) => ({ ...entry, run: replacement }));
      yield* stopping.release;
      yield* Fiber.join(stopped);

      expect((yield* findFeedback(yield* getItem(item.id), feedback.id)).run).toMatchObject(
        replacement,
      );
    }),
  );

  for (const action of ["pick", "new run"])
    it.live(`a ${action} made before completion takes the film lock stays live`, () =>
      Effect.gen(function* () {
        yield* (yield* FakeAgentDir).bin("claude", DONE);
        const ws = yield* Workspace;
        const { item, feedback } = yield* produce(plainPlan);
        const saved = yield* Ref.make(false);
        const finishing = yield* pause();

        const work = Effect.gen(function* () {
          const base = Option.getOrThrow(yield* liveComposition(item));
          const revision = yield* saveFilm(item, cut(140), base.revision);
          yield* saveVariant(item.id, feedback.id, "Agent", undefined, revision);
          yield* Ref.set(saved, true);
        });

        const completing = yield* Effect.forkChild(
          runWithWork(item.id, feedback.id, work).pipe(
            Effect.provideService(Workspace, {
              ...ws,
              exclusive: (key, effect) =>
                Effect.andThen(
                  Effect.flatMap(Ref.get(saved), (ready) =>
                    ready && key.startsWith("composition:") ? finishing.hold : Effect.void,
                  ),
                  ws.exclusive(key, effect),
                ),
            }),
          ),
        );

        yield* finishing.reached;
        const current = yield* getItem(item.id);
        const take = (yield* findFeedback(current, feedback.id)).variants!.saved[0]!;

        if (action === "pick") yield* pickVariant(item.id, feedback.id, take.id);
        else
          yield* changeFeedback(item.id, feedback.id, (entry) => ({
            ...entry,
            run: boardRun("replacement"),
          }));
        yield* finishing.release;
        yield* Fiber.join(completing);
        const after = yield* getItem(item.id);
        const entry = yield* findFeedback(after, feedback.id);

        if (action === "pick")
          expect(entry).toMatchObject({
            decision: "approved",
            variants: { picked: "Agent" },
            run: { status: "done" },
          });
        else
          expect(entry).toMatchObject({
            status: "open",
            run: { id: "replacement", status: "running" },
          });
        expect(Option.getOrThrow(yield* liveComposition(after)).revision).toBe(take.revision!);
      }),
    );

  it.live("keeps a style-framed production open until it has a style frame check", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      yield* fakes.bin("claude", DONE);
      const { item, feedback } = yield* produce(framedPlan);

      yield* runSavingFilm(item.id, feedback.id);

      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);

      expect(saved.status).toBe("open");
      expect(saved.run).toMatchObject({ status: "done", reply: "Done." });
    }),
  );

  it.live("finishes done and leaves the request open when the gate cannot read the film", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      yield* fakes.bin("claude", DONE);
      const fs = yield* FileSystem.FileSystem;
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Bread" });

      const { feedback } = yield* requestEdit(item.id, {
        body: "Produce the bread",
        creative: { kind: "produce", plan: framedPlan },
      });

      const since = baselineMillis(feedback);
      const later = new Date(since + 60_000);

      yield* runWithWork(
        item.id,
        feedback.id,
        Effect.gen(function* () {
          yield* ws.writeText(`${item.dir}/video.mp4`, "rendered");
          yield* fs.utimes(yield* ws.abs(`${item.dir}/video.mp4`), later, later);

          expect((yield* ws.stat(`${item.dir}/video.mp4`)).mtime).toBeGreaterThan(since);

          yield* ws.writeText(`${item.dir}/composition.json`, "{ broken");
        }),
      );

      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);

      expect(saved.status).toBe("open");
      expect(saved.run).toMatchObject({ status: "done", reply: "Done." });
    }),
  );

  it.live("still resolves an ordinary production request that changed its film", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      yield* fakes.bin("claude", DONE);
      const { item, feedback } = yield* produce(plainPlan);

      yield* runSavingFilm(item.id, feedback.id);

      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);

      expect(saved.status).toBe("resolved");
      expect(saved.resolution).toBe("Done.");
      expect(saved.run).toMatchObject({ status: "done", reply: "Done." });
    }),
  );
});
