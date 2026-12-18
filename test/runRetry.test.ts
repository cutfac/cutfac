import { describe, expect } from "bun:test";

import { Deferred, Effect, Fiber, Layer, Option } from "effect";

import { runEdit } from "../src/core/agentRun.ts";
import { refuse } from "../src/core/approval.ts";
import { defineVideo } from "../src/core/composition.ts";
import { liveComposition, saveCommand, saveFilm } from "../src/core/compositionStore.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import { requestEdit, restoreBefore } from "../src/core/edits.ts";
import { snapshotAfter } from "../src/core/editSnapshots.ts";
import { undo } from "../src/core/history.ts";
import { readHistory } from "../src/core/historyStore.ts";
import {
  createItem,
  findFeedback,
  getItem,
  mutateItem,
  updateFeedback,
} from "../src/core/items.ts";
import type { AgentRun } from "../src/core/schema.ts";
import { testEffect } from "./effect.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Run retry"), fakeAgents));

const DONE = `head -n 1 >/dev/null
echo '{"type":"result","subtype":"success","session_id":"s1","result":"Done."}'
`;

const waitingMaterial = (ready: Deferred.Deferred<void>, entered: Deferred.Deferred<void>) =>
  EditMaterial.of({
    prepare: () => Effect.void,
    ready: () =>
      Effect.gen(function* () {
        yield* Deferred.succeed(entered, undefined);
        yield* Deferred.await(ready);

        return [];
      }),
    resume: Effect.void,
  });

const film = (colors: string) =>
  defineVideo({
    version: 1,
    output: "Film.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes: Array.from(colors, (color, i) => ({
      id: `shot-${i}`,
      frames: 30,
      background: "#" + color.repeat(6),
      layers: [],
    })),
  });

const setRun = (itemId: string, feedbackId: string, run: AgentRun) =>
  mutateItem(itemId, (doc) =>
    updateFeedback(doc, itemId, feedbackId, (entry) => ({ ...entry, run })),
  );

describe("retrying a request after a stopped run", () => {
  it.live(
    "claims the request by clearing the earlier after side, then saves and restores its own",
    () =>
      Effect.gen(function* () {
        const fakes = yield* FakeAgentDir;
        yield* fakes.bin("claude", DONE);
        const item = yield* createItem({ title: "Retry" });
        const { id } = item;
        const read = Effect.map(liveComposition(item), Option.getOrThrow);
        yield* saveFilm(item, film("000"), undefined);
        const initial = yield* read;

        const { feedback } = yield* requestEdit(id, {
          body: "Speed up the opening",
          timecode: 0.5,
          end: 1,
        });

        const old = yield* saveCommand(
          id,
          { kind: "speed", rate: 2, range: { from: 0, until: 5 } },
          initial.revision,
          "agent",
        );

        yield* snapshotAfter(id, feedback.id);

        const stopped = yield* findFeedback(yield* getItem(id), feedback.id);

        expect(stopped.context?.afterRevision).toBe(old.revision);
        expect(stopped.context?.beforeRevision).toBe(initial.revision);
        const oldAfter = stopped.context?.after;
        expect(oldAfter).toBeString();
        yield* setRun(id, feedback.id, {
          agent: "claude",
          status: "stopped",
          startedAt: "2026-01-01T00:00:00.000Z",
          finishedAt: "2026-01-01T00:00:01.000Z",
          id: "run-old",
          host: process.pid,
          owned: false,
        });

        const gate = yield* Deferred.make<void>();
        const entered = yield* Deferred.make<void>();

        const retry = yield* Effect.forkChild(
          runEdit(undefined)(
            { itemId: id, feedbackId: feedback.id, agent: "claude" },
            () => Effect.void,
            refuse,
          ).pipe(Effect.provideService(EditMaterial, waitingMaterial(gate, entered))),
        );

        yield* Deferred.await(entered);
        const claimed = yield* findFeedback(yield* getItem(id), feedback.id);

        expect(claimed.run?.id).not.toBe("run-old");
        expect(claimed.run?.status).toBe("running");
        expect(claimed.context?.after).toBeUndefined();
        expect(claimed.context?.afterRevision).toBeUndefined();
        expect(claimed.context?.beforeRevision).toBe(stopped.context?.beforeRevision);
        expect(claimed.context?.before).toBe(stopped.context?.before);
        expect(claimed.context?.revision).toBe(stopped.context?.revision);
        expect(claimed.context?.anchor).toEqual(stopped.context?.anchor);
        expect(claimed.baseline).toBe(stopped.baseline);

        const retried = yield* saveCommand(
          id,
          { kind: "speed", rate: 2, range: { from: 5, until: 10 } },
          old.revision,
          "agent",
        );

        const history = yield* readHistory(yield* getItem(id));

        expect(history.versions.at(-1)).toMatchObject({
          feedbackId: feedback.id,
          revision: retried.revision,
          cause: "edit",
        });
        const retriedFilm = (yield* read).film;

        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(retry);

        const finished = yield* findFeedback(yield* getItem(id), feedback.id);
        const finalVersion = (yield* readHistory(yield* getItem(id))).versions.at(-1);

        expect(finished.run?.status).toBe("done");
        expect(finished.context?.afterRevision).toBe(retried.revision);
        expect(finished.context?.afterRevision).not.toBe(old.revision);
        expect(finished.context?.after).toBe(finalVersion?.file);
        expect(finished.context?.after).not.toBe(oldAfter);
        expect(finished.context?.beforeRevision).toBe(initial.revision);

        yield* restoreBefore(id, feedback.id);
        expect((yield* read).revision).toBe(initial.revision);

        yield* undo(id);
        expect((yield* read).revision).toBe(retried.revision);
        expect((yield* read).film).toEqual(retriedFilm);
      }),
  );
});
