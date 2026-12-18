import { describe, expect } from "bun:test";

import { Effect } from "effect";

import {
  addFeedback,
  createItem,
  findFeedback,
  getItem,
  mutateItem,
  resolveFeedback,
  updateFeedback,
} from "../src/core/items.ts";
import { settleInterruptedRuns } from "../src/core/runRecovery.ts";
import type { AgentRun } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Run recovery"));

const finishedPid = () => Bun.spawnSync(["true"]).pid;

const runningRun = (id: string, overrides: Partial<AgentRun> = {}): AgentRun => ({
  agent: "claude",
  status: "running",
  startedAt: "2026-01-01T00:00:00.000Z",
  id,
  host: 999999,
  owned: true,
  ...overrides,
});

const setRun = (itemId: string, feedbackId: string, run: AgentRun) =>
  mutateItem(itemId, (doc) =>
    updateFeedback(doc, itemId, feedbackId, (entry) => ({ ...entry, run })),
  );

const giveBefore = (itemId: string, feedbackId: string) =>
  mutateItem(itemId, (doc) =>
    updateFeedback(doc, itemId, feedbackId, (entry) => ({
      ...entry,
      baseline: "2026-01-01T00:00:00.000Z",
      context: { ...entry.context, before: `edits/${feedbackId}/before.mp4` },
    })),
  );

describe("settling interrupted runs", () => {
  it.live("settles runs whose process is gone and leaves live and waiting requests alone", () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Clip" });
      const dead = yield* addFeedback(item.id, { body: "Dead host" });
      const hostless = yield* addFeedback(item.id, { body: "No host" });
      const alive = yield* addFeedback(item.id, { body: "Alive" });
      const stale = yield* addFeedback(item.id, { body: "Stale" });
      const waiting = yield* addFeedback(item.id, { body: "Waiting" }, { agent: "claude" });
      const closed = yield* addFeedback(item.id, { body: "Closed" });

      yield* setRun(item.id, dead.feedback.id, runningRun("run-dead", { host: finishedPid() }));
      yield* setRun(item.id, hostless.feedback.id, runningRun("run-hostless", { host: undefined }));
      yield* setRun(item.id, alive.feedback.id, runningRun("run-alive", { host: process.pid }));
      yield* setRun(item.id, stale.feedback.id, runningRun("run-stale", { host: process.pid }));
      yield* mutateItem(item.id, (doc) =>
        updateFeedback(doc, item.id, waiting.feedback.id, (entry) => ({
          ...entry,
          run: runningRun("run-waiting"),
        })),
      );
      yield* setRun(item.id, closed.feedback.id, runningRun("run-closed", { host: finishedPid() }));
      yield* resolveFeedback(item.id, closed.feedback.id, "Done");

      const settled = yield* settleInterruptedRuns((itemId, feedbackId) =>
        Effect.succeed(itemId === item.id && feedbackId === alive.feedback.id),
      );

      expect(settled).toBe(4);
      const doc = (yield* getItem(item.id)).doc;
      const of = (id: string) => doc.feedback.find((entry) => entry.id === id);

      for (const id of [
        dead.feedback.id,
        hostless.feedback.id,
        closed.feedback.id,
        stale.feedback.id,
      ]) {
        expect(of(id)?.run).toMatchObject({ status: "stopped", interrupted: true });
        expect(of(id)?.run?.finishedAt).toBeDefined();
      }

      expect(of(alive.feedback.id)?.run).toMatchObject({ status: "running", id: "run-alive" });
      expect(of(alive.feedback.id)?.run?.interrupted).toBeUndefined();
      expect(of(waiting.feedback.id)?.waiting).toBe("claude");
      expect(of(waiting.feedback.id)?.run).toMatchObject({ status: "running", id: "run-waiting" });
    }),
  );

  it.live("does not overwrite a new run recorded before settling", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Clip" });
      yield* ws.writeText(`items/${item.id}/video.mp4`, "edited");

      const { feedback } = yield* addFeedback(item.id, {
        body: "Trim it",
        media: "video.mp4",
      });

      yield* giveBefore(item.id, feedback.id);
      yield* setRun(item.id, feedback.id, runningRun("run-old", { host: process.pid }));

      const settled = yield* settleInterruptedRuns((itemId, feedbackId) =>
        Effect.gen(function* () {
          if (itemId === item.id && feedbackId === feedback.id)
            yield* setRun(item.id, feedback.id, runningRun("run-new", { host: process.pid }));

          return false;
        }).pipe(Effect.provideService(Workspace, ws), Effect.orDie),
      );

      expect(settled).toBe(0);
      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);
      expect(saved.run).toMatchObject({ status: "running", id: "run-new", host: process.pid });
      expect(saved.context?.after).toBeUndefined();
    }),
  );

  it.live("settles other items when one item.yaml cannot be read", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Good" });
      const { feedback } = yield* addFeedback(item.id, { body: "Trim it" });
      yield* setRun(item.id, feedback.id, runningRun("run-dead", { host: finishedPid() }));
      yield* ws.writeText("items/broken/item.yaml", "title: [unterminated");

      const settled = yield* settleInterruptedRuns(() => Effect.succeed(false));

      expect(settled).toBe(1);
      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);
      expect(saved.run).toMatchObject({ status: "stopped", interrupted: true });
      expect(saved.run?.finishedAt).toBeDefined();
    }),
  );
});
