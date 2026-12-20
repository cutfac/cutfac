import { expect } from "bun:test";
import { basename } from "node:path";

import { Effect, Layer } from "effect";

import { connectCodex, mcpLaunch } from "../src/core/agents.ts";
import { TempRoots } from "../src/core/codexEntries.ts";
import { CodexCommandTimeout } from "../src/core/codexLock.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { fakeCodexHome } from "./fakeCodex.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Test"), fakeAgents));

/** Connect this workspace while `codex mcp add` hangs, made to stand `codex` up with `hooks`. */
const connectWhileHung = (hooks: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const codex = yield* fakeCodexHome();
    const hold = `hold-add-${basename(ws.root)}`;

    for (const hook of [...hooks, hold]) yield* codex.put(hook, "");

    const connection = yield* codex
      .provide(connectCodex(mcpLaunch({ command: "/opt/cutfac", args: [] }, ws.root)))
      .pipe(Effect.provideService(TempRoots, []), Effect.provideService(CodexCommandTimeout, 300));

    yield* codex.remove(hold);
    yield* Effect.sleep("500 millis");

    return { connection, servers: yield* codex.servers };
  });

it.live("stops a codex command that runs too long while holding the lock, writing nothing", () =>
  Effect.gen(function* () {
    const { connection, servers } = yield* connectWhileHung([]);

    expect(connection).toMatchObject({ ok: false, detail: expect.stringContaining("took longer") });
    expect(servers).toEqual({});
  }),
);

it.live(
  "kills a codex command that ignores being stopped before it can write",
  () =>
    Effect.gen(function* () {
      const { connection, servers } = yield* connectWhileHung(["ignore-term"]);

      expect(connection).toMatchObject({
        ok: false,
        detail: expect.stringContaining("took longer"),
      });
      expect(servers).toEqual({});
    }),
  15_000,
);
