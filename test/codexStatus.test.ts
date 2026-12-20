import { describe, expect } from "bun:test";

import { Effect, Layer } from "effect";

import { agentStatus } from "../src/core/agents.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { codexTable, cutfacTable, fakeCodexHome } from "./fakeCodex.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Test"), fakeAgents));

type FakeCodex = Effect.Success<ReturnType<typeof fakeCodexHome>>;

const codexConnected = (codex: FakeCodex) =>
  Effect.map(codex.provide(agentStatus()), (status) => status[1]?.connected);

/** A line Codex reads and Cutfac's TOML reader rejects, so Cutfac can't parse the file. */
const DATED = "started = 2001-11-30\n";

/** An entry for `root` that some other program wrote, under this workspace's name. */
const wrapper = (root: string) =>
  codexTable("cutfac-test", "node", ["/opt/wrapper.js", "--workspace", root]);

describe("Codex status", () => {
  it.live("is connected by an entry Cutfac registered for this root, whatever its name", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();

      yield* codex.seed(cutfacTable("cutfac-test-0a1b2c", ws.root));

      expect(yield* codexConnected(codex)).toBe(true);
    }),
  );

  it.live("is not connected by an entry for this root that Cutfac didn't write", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const codex = yield* fakeCodexHome();

      yield* codex.seed(wrapper(ws.root));

      expect(yield* codexConnected(codex)).toBe(false);
    }),
  );

  const unparsable = [
    ["is connected by Cutfac's entry", "cutfac-test", true],
    ["is connected by Cutfac's entry under another name", "cutfac-test-0a1b2c", true],
    ["is not connected by an entry Cutfac didn't write", undefined, false],
  ] as const;

  for (const [label, name, connected] of unparsable) {
    it.live(`with a config Cutfac can't parse, ${label}`, () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const codex = yield* fakeCodexHome();
        const entry = name === undefined ? wrapper(ws.root) : cutfacTable(name, ws.root);

        yield* codex.seed(`${DATED}${entry}`);

        expect(yield* codexConnected(codex)).toBe(connected);
      }),
    );
  }
});
