import { describe, expect } from "bun:test";
import { join } from "node:path";

import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Ref, Stream } from "effect";
import type { Crypto } from "effect";

import type { RunEvent } from "../src/core/agentParse.ts";
import { type RunInput, editRuns, runEdit } from "../src/core/agentRun.ts";
import { refuse } from "../src/core/approval.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import { waitingLine } from "../src/core/editWaiting.ts";
import { readHistory } from "../src/core/historyStore.ts";
import {
  addFeedback,
  createItem,
  findFeedback,
  getItem,
  mutateItem,
  updateFeedback,
} from "../src/core/items.ts";
import { type Runner, type Runs, makeRunRegistry } from "../src/core/runRegistry.ts";
import type { AgentRun } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Run lifecycle"), fakeAgents));

type Gate = Deferred.Deferred<void>;

const DONE = `head -n 1 >/dev/null
echo '{"type":"result","subtype":"success","session_id":"s1","result":"Done."}'
`;

const material = (ready: Effect.Effect<ReadonlyArray<string>> = Effect.succeed([])) =>
  EditMaterial.of({
    prepare: () => Effect.void,
    ready: () => ready,
    resume: Effect.void,
  });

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

const gatedEditSetup = () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Clip" });

    const { feedback } = yield* addFeedback(
      item.id,
      { body: "Trim it" },
      { agent: "claude", model: "opus", effort: "high" },
    );

    const input: RunInput = {
      itemId: item.id,
      feedbackId: feedback.id,
      agent: "claude",
      model: "opus",
      effort: "high",
    };

    const gate = yield* Deferred.make<void>();
    const entered = yield* Deferred.make<void>();

    return { item, feedback, input, gate, entered };
  });

/** Board runs whose `held` event waits at `gate`, once it signals `entered`. */
const gatedRegistry = (gate: Gate, entered: Gate, held: RunEvent["type"] = "start") =>
  makeRunRegistry(
    editRuns((input, emit, ask, ready, settle) =>
      runEdit(undefined)(
        input,
        (event) =>
          event.type === held
            ? Effect.gen(function* () {
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(gate);
                yield* emit(event);
              })
            : emit(event),
        ask,
        ready,
        settle,
      ),
    ),
  ).pipe(Effect.provideService(EditMaterial, material()));

const expectNotNextWaiting = (itemId: string, input: RunInput, skipped: string) =>
  Effect.gen(function* () {
    const other = yield* addFeedback(itemId, { body: "Other" }, { agent: "claude" });
    const spec = editRuns<never>(() => Effect.void);
    const next = yield* spec.next?.(input) ?? Effect.succeed(Option.none<RunInput>());

    expect(Option.getOrUndefined(next)?.feedbackId).toBe(other.feedback.id);
    expect(waitingLine((yield* getItem(itemId)).doc).map((f) => f.id)).not.toContain(skipped);
  });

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

describe("a run's claim over its request", () => {
  it.live("claims the run before material is ready and saves the before side only after", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      yield* fakes.bin("claude", DONE);
      const item = yield* createItem({ title: "Clip" });
      const { feedback } = yield* addFeedback(item.id, { body: "Trim it" });
      const gate = yield* Deferred.make<void>();
      const entered = yield* Deferred.make<void>();

      const run = yield* Effect.forkChild(
        runEdit(undefined)(
          { itemId: item.id, feedbackId: feedback.id, agent: "claude" },
          () => Effect.void,
          refuse,
        ).pipe(Effect.provideService(EditMaterial, waitingMaterial(gate, entered))),
      );

      yield* Deferred.await(entered);
      const claimed = yield* findFeedback(yield* getItem(item.id), feedback.id);

      expect(claimed.run).toMatchObject({
        status: "running",
        host: process.pid,
        owned: false,
      });
      expect(claimed.run?.id).toBeString();
      expect(claimed.waiting).toBeUndefined();
      expect(claimed.baseline).toBeUndefined();
      expect(claimed.context?.before).toBeUndefined();

      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(run);
      const finished = yield* findFeedback(yield* getItem(item.id), feedback.id);

      expect(finished.run?.status).toBe("done");
      expect(finished.baseline).toBeDefined();
    }),
  );

  it.live("an interrupt before the claim leaves the earlier record alone", () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Clip" });
      const { feedback } = yield* addFeedback(item.id, { body: "Trim it" });
      yield* setRun(item.id, feedback.id, {
        agent: "claude",
        status: "failed",
        startedAt: "2026-01-01T00:00:00.000Z",
        id: "run-old",
        host: process.pid,
        owned: false,
        error: "boom",
      });

      const entered = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();

      const run = yield* Effect.forkChild(
        runEdit(undefined)(
          { itemId: item.id, feedbackId: feedback.id, agent: "claude" },
          (event) =>
            event.type === "start"
              ? Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(gate))
              : Effect.void,
          refuse,
        ).pipe(Effect.provideService(EditMaterial, material())),
      );

      yield* Deferred.await(entered);
      yield* Fiber.interrupt(run);

      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);
      expect(saved.run).toMatchObject({ status: "failed", id: "run-old", error: "boom" });
    }),
  );

  it.live("a stop that arrived before the claim leaves the run not interrupted", () =>
    Effect.gen(function* () {
      const { item, feedback, input, gate, entered } = yield* gatedEditSetup();
      const registry = yield* gatedRegistry(gate, entered);

      yield* registry.start(input);
      yield* Deferred.await(entered);

      const beforeStop = yield* findFeedback(yield* getItem(item.id), feedback.id);
      expect(beforeStop.waiting).toBe("claude");
      expect(beforeStop.run).toBeUndefined();

      expect(yield* registry.stop(item.id)).toBe(true);
      yield* Deferred.succeed(gate, undefined);

      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);
      expect(saved.waiting).toBeUndefined();
      expect(saved.model).toBeUndefined();
      expect(saved.effort).toBeUndefined();
      expect(saved.run).toMatchObject({
        agent: "claude",
        model: "opus",
        effort: "high",
        status: "stopped",
      });
      expect(saved.run?.interrupted).toBeUndefined();
      expect(saved.run?.startedAt).toBeString();
      expect(saved.run?.finishedAt).toBeString();

      yield* expectNotNextWaiting(item.id, input, feedback.id);
    }),
  );

  it.live("a shutdown before the claim clears the waiting line and marks it interrupted", () =>
    Effect.gen(function* () {
      const { item, feedback, input, gate, entered } = yield* gatedEditSetup();
      const registryReady = yield* Deferred.make<Runs<RunInput>>();
      const close = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();

      yield* Effect.forkChild(
        Effect.gen(function* () {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const registry = yield* gatedRegistry(gate, entered);

              yield* Deferred.succeed(registryReady, registry);
              yield* Deferred.await(close);
            }),
          );
          yield* Deferred.succeed(closed, undefined);
        }),
      );

      const registry = yield* Deferred.await(registryReady);
      yield* registry.start(input);
      yield* Deferred.await(entered);
      yield* Deferred.succeed(close, undefined);
      yield* Deferred.await(closed);
      yield* Deferred.succeed(gate, undefined);

      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);
      expect(saved.waiting).toBeUndefined();
      expect(saved.model).toBeUndefined();
      expect(saved.effort).toBeUndefined();
      expect(saved.run).toMatchObject({
        agent: "claude",
        model: "opus",
        effort: "high",
        status: "stopped",
        interrupted: true,
      });
      expect(saved.run?.startedAt).toBeString();
      expect(saved.run?.finishedAt).toBeString();

      yield* expectNotNextWaiting(item.id, input, feedback.id);
    }),
  );
});

describe("stopping a run", () => {
  it.live("marks the run stopped on disk before the runner is interrupted", () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Clip" });
      const { feedback } = yield* addFeedback(item.id, { body: "Trim it" });
      yield* setRun(item.id, feedback.id, runningRun("run-stop", { host: process.pid }));

      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const seen = yield* Ref.make<string | undefined>(undefined);

      const runner: Runner<RunInput, Workspace | Crypto.Crypto> = (run, emit) =>
        Effect.gen(function* () {
          yield* emit({ type: "start", subject: run.feedbackId, agent: run.agent });
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(finish);
          yield* emit({ type: "done", reply: "ok" });
        }).pipe(
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              const f = yield* findFeedback(yield* getItem(run.itemId), run.feedbackId);
              yield* Ref.set(seen, f.run?.status);
            }).pipe(Effect.orDie),
          ),
        );

      const registry = yield* makeRunRegistry(editRuns(runner));
      yield* registry.start({ itemId: item.id, feedbackId: feedback.id, agent: "claude" });
      yield* Deferred.await(started);

      expect(yield* registry.stop(item.id)).toBe(true);
      expect(yield* Ref.get(seen)).toBe("stopped");

      const stopped = yield* findFeedback(yield* getItem(item.id), feedback.id);
      expect(stopped.run).toMatchObject({ status: "stopped", id: "run-stop" });
      expect(stopped.run?.finishedAt).toBeUndefined();
      expect(stopped.run?.interrupted).toBeUndefined();
    }),
  );

  it.live("a user stop while material is still preparing saves no after side or history", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Clip" });

      const { feedback } = yield* addFeedback(item.id, {
        body: "Trim it",
        media: "video.mp4",
      });

      yield* ws.writeText(`items/${item.id}/video.mp4`, "edited");
      yield* ws.writeText(`items/${item.id}/edits/${feedback.id}/before.mp4`, "original");
      yield* giveBefore(item.id, feedback.id);

      const gate = yield* Deferred.make<void>();
      const entered = yield* Deferred.make<void>();

      const registry = yield* makeRunRegistry(editRuns(runEdit(undefined))).pipe(
        Effect.provideService(EditMaterial, waitingMaterial(gate, entered)),
      );

      yield* registry.start({ itemId: item.id, feedbackId: feedback.id, agent: "claude" });
      yield* Deferred.await(entered);
      const claimed = yield* findFeedback(yield* getItem(item.id), feedback.id);

      expect(claimed.run?.status).toBe("running");
      expect(yield* registry.stop(item.id)).toBe(true);

      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);
      expect(saved.run).toMatchObject({ status: "stopped", id: claimed.run?.id });
      expect(saved.run?.finishedAt).toBeDefined();
      expect(saved.run?.interrupted).toBeUndefined();
      expect(saved.context?.after).toBeUndefined();

      const history = yield* readHistory(yield* getItem(item.id));
      expect(
        history.versions.filter(
          (version) => version.feedbackId === feedback.id && version.cause === "edit",
        ),
      ).toEqual([]);
    }),
  );

  it.live("closing the registry scope marks the running run interrupted", () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Clip" });
      const { feedback } = yield* addFeedback(item.id, { body: "Trim it" });
      const gate = yield* Deferred.make<void>();
      const entered = yield* Deferred.make<void>();

      const runId = yield* Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* makeRunRegistry(editRuns(runEdit(undefined))).pipe(
            Effect.provideService(EditMaterial, waitingMaterial(gate, entered)),
          );

          yield* registry.start({ itemId: item.id, feedbackId: feedback.id, agent: "claude" });
          yield* Deferred.await(entered);

          return (yield* findFeedback(yield* getItem(item.id), feedback.id)).run?.id;
        }),
      );

      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);
      expect(saved.run).toMatchObject({ status: "stopped", interrupted: true, id: runId });
      expect(saved.run?.finishedAt).toBeDefined();
    }),
  );

  it.live("an interrupt after the run recorded done leaves the done record alone", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      yield* fakes.bin("claude", DONE);
      const item = yield* createItem({ title: "Clip" });
      const { feedback } = yield* addFeedback(item.id, { body: "Trim it" });
      const recorded = yield* Deferred.make<void>();
      const linger = yield* Deferred.make<void>();

      const run = yield* Effect.forkChild(
        runEdit(undefined)(
          { itemId: item.id, feedbackId: feedback.id, agent: "claude" },
          (event) =>
            event.type === "done"
              ? Effect.andThen(Deferred.succeed(recorded, undefined), Deferred.await(linger))
              : Effect.void,
          refuse,
        ).pipe(Effect.provideService(EditMaterial, material())),
      );

      yield* Deferred.await(recorded);
      yield* Fiber.interrupt(run);

      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);
      expect(saved.run?.status).toBe("done");
      expect(saved.run?.reply).toBe("Done.");
      expect(saved.run?.finishedAt).toBeDefined();
    }),
  );

  it.live("a stop between the saved result and its event leaves the run done everywhere", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      yield* fakes.bin("claude", DONE);
      const { item, feedback, input, gate, entered } = yield* gatedEditSetup();
      const registry = yield* gatedRegistry(gate, entered, "done");
      const { events } = yield* registry.subscribe(item.id);
      const ends = new Set<RunEvent["type"]>(["done", "stopped", "error"]);

      const end = yield* Effect.forkChild(
        Stream.runHead(Stream.filter(events, (event) => ends.has(event.type))),
      );

      yield* registry.start(input);
      yield* Deferred.await(entered);
      const stopped = yield* registry.stop(item.id);
      yield* Deferred.succeed(gate, undefined);
      const board = Option.getOrUndefined(yield* Fiber.join(end))?.type;
      const saved = yield* findFeedback(yield* getItem(item.id), feedback.id);

      expect({ stopped, board, disk: saved.run?.status }).toEqual({
        stopped: false,
        board: "done",
        disk: "done",
      });
    }),
  );
});

describe("the run's MCP token", () => {
  it.live("passes this run's token to the MCP server the agent starts", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const fs = yield* FileSystem.FileSystem;
      yield* fakes.bin(
        "claude",
        `head -n 1 >/dev/null
printf '%s\\0' "$@" > "${fakes.calls}/args"
echo '{"type":"result","subtype":"success","session_id":"s1","result":"Done."}'
`,
      );
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Clip" });
      const { feedback } = yield* addFeedback(item.id, { body: "Trim it" });
      const cli = { command: "bun", args: ["/opt/cutfac/src/cli.ts"] };

      yield* runEdit(cli)(
        { itemId: item.id, feedbackId: feedback.id, agent: "claude" },
        () => Effect.void,
        refuse,
      ).pipe(Effect.provideService(EditMaterial, material()));

      const argv = (yield* Effect.orDie(fs.readFileString(join(fakes.calls, "args")))).split("\0");
      const config = JSON.parse(argv[argv.indexOf("--mcp-config") + 1] ?? "{}");
      const args: ReadonlyArray<string> = config.mcpServers.cutfac.args;
      const run = (yield* findFeedback(yield* getItem(item.id), feedback.id)).run;

      expect(run?.owned).toBe(true);
      expect(run?.id).toBeString();
      expect(args.slice(0, 4)).toEqual(["/opt/cutfac/src/cli.ts", "mcp", "--workspace", ws.root]);
      expect(args[args.indexOf("--run") + 1]).toBe(
        JSON.stringify({ item: item.id, request: feedback.id, run: run?.id }),
      );
    }),
  );
});
