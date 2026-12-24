import { expect } from "bun:test";
import { join } from "node:path";

import { ConfigProvider, Effect, Layer, Option, Stream } from "effect";

import { setAgentPermissions } from "../src/core/agentPermissions.ts";
import { editRuns, runEdit } from "../src/core/agentRun.ts";
import { AppData } from "../src/core/appData.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import {
  addFeedback,
  createItem,
  findFeedback,
  getItem,
  mutateItem,
  updateFeedback,
} from "../src/core/items.ts";
import { makeRunRegistry } from "../src/core/runRegistry.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { ended } from "./fakeAgent.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(
  EditMaterial.layer.pipe(Layer.provideMerge(Layer.merge(tempWorkspace("Clips"), fakeAgents))),
);

const agent = "antigravity";

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const board = Effect.gen(function* () {
  const ws = yield* Workspace;
  const fakes = yield* FakeAgentDir;
  const path = join(fakes.dir, "bin");
  const config = ConfigProvider.fromEnv({ env: { PATH: path, HOME: fakes.dir } });

  const sandbox = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, config),
      Effect.provideService(AppData, Option.some(fakes.dir)),
    );

  const { id } = yield* createItem({ title: "Clip" });
  const cli = { command: "/fixture/cutfac", args: [] };
  const runs = yield* sandbox(makeRunRegistry(editRuns(runEdit(cli))));
  const peer = join(import.meta.dir, "antigravityRunSupport.ts");

  const start = Effect.fnUntraced(function* (
    turn: "first" | "second" | "resume" | "stop" | "stale" | "unknown",
  ) {
    yield* fakes.bin(
      "agy",
      `case "$*" in
  --version) echo '1.6.4'; exit 0 ;;
  "login --status") exit ${turn === "unknown" ? 2 : 0} ;;
esac
case " $* " in *" acp "*) ;; *) exit 2 ;; esac
exec /usr/bin/env -i HOME=${quote(fakes.dir)} PATH=${quote(path)} \
${quote(process.execPath)} --no-env-file ${quote(peer)} ${quote(ws.root)} ${turn}
`,
    );
    yield* ws.writeText(".prompt-seen", "");
    yield* sandbox(setAgentPermissions({ agent, mode: turn === "first" ? "edit" : "auto" }));
    const { feedback } = yield* addFeedback(id, { body: "Preview the cut" });
    yield* runs.start({
      itemId: id,
      feedbackId: feedback.id,
      agent,
      model: "gemini-pro",
      effort: turn === "first" ? "high" : "low",
    });
    const { events } = yield* runs.subscribe(id);
    const saved = Effect.flatMap(getItem(id), (item) => findFeedback(item, feedback.id));

    return { events, saved };
  });

  return { ws, id, runs, start };
});

it.live("an inconclusive login status leaves sign-in to the user after session/new fails", () =>
  Effect.gen(function* () {
    const { ws, start } = yield* board;
    const { events, saved } = yield* start("unknown");
    const seen = yield* events.pipe(Stream.takeUntil(ended), Stream.runCollect);

    expect(yield* ws.exists(".auth-attempt")).toBe(false);
    expect(yield* ws.exists(".new-refused")).toBe(true);
    expect(seen.at(-1)).toMatchObject({ type: "error", signedOut: true });
    expect((yield* saved).run?.error).toContain("agy login");
  }),
);

it.live(
  "signed-in Antigravity authenticates before new, load and resume with fresh ownership, then Stop cancels both typed requests and the prompt",
  () =>
    Effect.gen(function* () {
      const { ws, id, runs, start } = yield* board;
      const owners = new Set<string>();

      for (const [turn, reply] of [
        ["first", "First preview."],
        ["second", "Second preview."],
        ["resume", "Resumed preview."],
      ] as const) {
        const { events, saved } = yield* start(turn);

        const seen = yield* events.pipe(
          Stream.takeUntil(ended),
          Stream.tap((event) => {
            if (event.type !== "approval") return Effect.void;

            return Effect.map(runs.answer(id, event.id, "allow"), (ok) => expect(ok).toBe(true));
          }),
          Stream.runCollect,
        );

        expect(seen.at(-1)).toMatchObject({ type: "done", reply });
        expect(seen.filter((event) => event.type === "text")).toEqual([
          { type: "text", text: reply },
        ]);
        expect((yield* getItem(id)).doc.sessions.antigravity).toBe("fixture-session");
        const { run } = yield* saved;
        expect(run).toMatchObject({ status: "done", reply });

        if (run?.id) owners.add(run.id);
      }

      yield* ws.writeText(".stop-receipts", "");
      const { events, saved } = yield* start("stop");

      const waiting = yield* events.pipe(
        Stream.filter((event) => event.type === "approval" || ended(event)),
        Stream.takeUntil(ended),
        Stream.take(2),
        Stream.runCollect,
      );

      expect(waiting.map((event) => event.type)).toEqual(["approval", "approval"]);
      const pending = yield* runs.pending(id);
      expect(pending.map((ask) => ask.kind).toSorted()).toEqual(["command", "question"]);

      expect(yield* runs.stop(id).pipe(Effect.timeout("5 seconds"))).toBe(true);
      expect(yield* runs.pending(id)).toEqual([]);
      expect(yield* runs.isRunning(id)).toBe(false);
      const log = yield* runs.subscribe(id);
      const stopped = yield* log.events.pipe(Stream.takeUntil(ended), Stream.runCollect);
      expect(stopped.at(-1)?.type).toBe("stopped");
      expect(
        stopped
          .flatMap((event) => (event.type === "approval-settled" ? [event.id] : []))
          .toSorted(),
      ).toEqual(pending.map((ask) => ask.id).toSorted());
      const { run } = yield* saved;
      expect(run?.status).toBe("stopped");
      expect(run?.finishedAt).toBeDefined();

      if (run?.id) owners.add(run.id);
      expect(owners.size).toBe(4);
      expect((yield* ws.readText(".stop-receipts")).split("\n").toSorted()).toEqual([
        "form:cancel",
        "permission:cancelled",
        "session/cancel",
      ]);
    }).pipe(Effect.timeout("15 seconds")),
  20_000,
);

it.live(
  "an expired Antigravity session starts one fresh prompt with bounded chat from that agent only",
  () =>
    Effect.gen(function* () {
      const { ws, id, start } = yield* board;

      for (const [provider, body, reply] of [
        [agent, "Earlier grade", "z".repeat(32_000)],
        [agent, "Keep the amber sky", "Locked the sepia grade"],
        ["codex", "other-provider request", "other-provider answer"],
      ] as const) {
        const { feedback } = yield* addFeedback(id, { body });
        yield* mutateItem(id, (doc) =>
          updateFeedback(doc, id, feedback.id, (entry) => ({
            ...entry,
            run: { agent: provider, status: "done", startedAt: entry.at, reply },
          })),
        );
      }

      yield* mutateItem(id, (doc) =>
        Effect.succeed({ ...doc, sessions: { ...doc.sessions, antigravity: "expired" } }),
      );
      const { events } = yield* start("stale");
      const seen = yield* events.pipe(Stream.takeUntil(ended), Stream.runCollect);
      expect(seen.at(-1)).toMatchObject({ type: "done", reply: "Restored preview." });
      expect((yield* getItem(id)).doc.sessions.antigravity).toBe("fixture-session");
      expect(yield* ws.readText(".fresh-prompt")).toBe(
        JSON.stringify({
          repeated: false,
          user: true,
          reply: true,
          unrelated: false,
          oversized: false,
        }),
      );
    }).pipe(Effect.timeout("10 seconds")),
  15_000,
);
