import { expect } from "bun:test";

import { Deferred, Effect, Fiber, Option } from "effect";

import { AgentProcesses } from "../src/core/agentProcesses.ts";
import { editRuns, RunRegistry } from "../src/core/agentRun.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { newUuid } from "../src/core/crypto.ts";
import { Conflict, InvalidRequest, StaleRevision } from "../src/core/errors.ts";
import { addFeedback, createItem } from "../src/core/items.ts";
import { makeRenders, readRender, Renders } from "../src/core/render.ts";
import type { RunToken } from "../src/core/runOwnership.ts";
import { setRun } from "../src/core/runQueue.ts";
import { makeRunRegistry } from "../src/core/runRegistry.ts";
import type { AgentRun } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { createCountedItem, DesktopData, FREE_VIDEOS, FreeLimitReached } from "../src/plan.ts";
import { desktopRenderHandler } from "../src/server/desktopRenderDispatch.ts";
import { cut, it } from "./compositionTimingSupport.ts";

const handler = (runs: RunRegistry["Service"]) =>
  desktopRenderHandler.pipe(
    Effect.provideService(RunRegistry, runs),
    Effect.provideService(AgentProcesses, {
      track: () => Effect.void,
      owns: (_, peer) => Effect.succeed(peer === process.pid),
    }),
    Effect.provideServiceEffect(Renders, makeRenders),
  );

const edit = Effect.gen(function* () {
  const item = yield* createItem({ title: "Clip" });
  const { feedback } = yield* addFeedback(item.id, { body: "Rotate the card" });
  const input = { itemId: item.id, feedbackId: feedback.id, agent: "codex" } as const;
  const owner = { item: item.id, request: feedback.id, run: yield* newUuid };

  const run = {
    agent: input.agent,
    id: owner.run,
    startedAt: feedback.at,
    status: "running",
    host: process.pid,
    owned: true,
  } as const;

  return { item, input, owner, run };
});

it.live(
  "desktop access needs the registered peer, the active request and its sole live record",
  () =>
    Effect.gen(function* () {
      const { item, input, owner, run } = yield* edit;
      const runs = yield* makeRunRegistry(editRuns(() => Effect.never));
      const handle = yield* handler(runs);

      const probe = (token?: RunToken, peer = process.pid, id = item.id) =>
        handle(peer, { kind: "probe", id, owner: token }, () => Effect.void, Effect.succeed(true));

      expect(yield* probe()).toEqual({ kind: "ready" });
      expect(yield* Effect.flip(probe(undefined, process.pid, `./${item.id}`))).toBeInstanceOf(
        Conflict,
      );
      expect(yield* Effect.flip(probe(owner))).toBeInstanceOf(Conflict);

      yield* runs.start(input);
      expect(yield* Effect.flip(probe())).toBeInstanceOf(Conflict);

      const record = (change: Partial<AgentRun> = {}) =>
        setRun(item.id, owner.request, { ...run, ...change });

      yield* record();
      expect(yield* probe(owner)).toEqual({ kind: "ready" });
      expect(yield* Effect.flip(probe(owner, process.pid + 1))).toBeInstanceOf(Conflict);
      expect(yield* Effect.flip(probe({ ...owner, item: "other" }))).toBeInstanceOf(Conflict);

      for (const change of [
        { owned: false },
        { host: undefined },
        { id: yield* newUuid },
        { status: "stopped" },
      ] as const) {
        yield* record(change);
        expect(yield* Effect.flip(probe(owner))).toBeInstanceOf(Conflict);
      }

      yield* record();
      const other = yield* addFeedback(item.id, { body: "Another edit" });
      const otherRun = { ...run, id: yield* newUuid, owned: false };
      yield* setRun(item.id, other.feedback.id, otherRun);
      expect(yield* Effect.flip(probe(owner))).toBeInstanceOf(Conflict);
      yield* runs.stop(item.id);
      expect(yield* Effect.flip(probe())).toBeInstanceOf(Conflict);
      yield* setRun(item.id, other.feedback.id, { ...otherRun, status: "stopped" });
      yield* record();
      yield* runs.start({ ...input, feedbackId: other.feedback.id });
      expect(yield* Effect.flip(probe(owner))).toBeInstanceOf(Conflict);
    }),
);

const film = cut(
  [
    {
      kind: "box",
      id: "card",
      x: 20,
      y: 20,
      width: 25,
      height: 15,
      color: "#ffffff",
      rotation: 10,
    },
  ],
  4,
);

it.live("desktop dispatch rejects CPU and stale plans and enforces the sidecar's own limit", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const data = Option.some(yield* ws.abs("app"));

    for (const n of Array.from({ length: FREE_VIDEOS }).keys())
      yield* createCountedItem({ title: `Counted ${n}` }).pipe(
        Effect.provideService(DesktopData, data),
      );

    const item = yield* createItem({ title: "Uncounted" });
    const runs = yield* makeRunRegistry(editRuns(() => Effect.never));
    const handle = yield* handler(runs).pipe(Effect.provideService(DesktopData, data));

    const render = (revision: string) =>
      handle(
        process.pid,
        { kind: "render", intent: { id: item.id, revision, publish: true } },
        () => Effect.void,
        Effect.succeed(true),
      );

    const cpu = yield* saveFilm(item, cut([]), undefined);
    expect(yield* Effect.flip(render(cpu))).toBeInstanceOf(InvalidRequest);
    const gpu = yield* saveFilm(item, film, cpu);
    expect(yield* Effect.flip(render(cpu))).toBeInstanceOf(StaleRevision);
    expect(yield* Effect.flip(render(gpu))).toBeInstanceOf(FreeLimitReached);
    expect(Option.isNone(yield* readRender(item.id))).toBe(true);
  }),
);

it.live(
  "a pending desktop render loses access as soon as a stop begins, before the disk save",
  () =>
    Effect.gen(function* () {
      const { item, input, owner, run } = yield* edit;
      const revision = yield* saveFilm(item, film, undefined);
      const started = yield* Deferred.make<void>();
      const stopping = yield* Deferred.make<void>();
      const recorded = yield* Deferred.make<void>();

      const runs = yield* makeRunRegistry({
        ...editRuns(() => Effect.never),
        stopping: (_, reason) =>
          reason === "shutdown"
            ? Effect.void
            : Effect.andThen(Deferred.succeed(stopping, undefined), Deferred.await(recorded)),
      });

      yield* runs.start(input);
      yield* setRun(item.id, owner.request, run);
      const handle = yield* handler(runs);

      const pending = yield* Effect.forkChild(
        handle(
          process.pid,
          { kind: "render", owner, intent: { id: item.id, revision, publish: true } },
          () => Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
          Effect.succeed(true),
        ),
      );

      yield* Deferred.await(started).pipe(Effect.timeout("2 seconds"));
      const stop = yield* Effect.forkChild(runs.stop(item.id));

      const reply = yield* Deferred.await(stopping).pipe(
        Effect.andThen(Fiber.join(pending)),
        Effect.timeout("3 seconds"),
        Effect.ensuring(Deferred.succeed(recorded, undefined)),
      );

      yield* Fiber.join(stop);

      const saved = Option.getOrThrow(yield* readRender(item.id));

      expect(["failed", "stopped"]).toContain(saved.status);
      expect(reply).toMatchObject({
        kind: "result",
        state: { jobId: saved.jobId, status: saved.status },
      });
    }),
);
