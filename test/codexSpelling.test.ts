import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Each test opens the workspace under the spelling it checks, so it provides that workspace itself.
// @effect-diagnostics strictEffectProvide:off
import { Effect, FileSystem, Layer } from "effect";

import { agentStatus, connectCodex, mcpLaunch } from "../src/core/agents.ts";
import { TempRoots } from "../src/core/codexEntries.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { cutfacTable, fakeCodexHome } from "./fakeCodex.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Test"), fakeAgents));

/** Whether the temp folder's volume finds a folder named `name` when asked for `spelled`. */
function findsAs(name: string, spelled: string) {
  const dir = mkdtempSync(join(tmpdir(), "cutfac-spelling-"));

  try {
    mkdirSync(join(dir, name));

    return existsSync(join(dir, spelled));
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const KOREAN = "작업";

const SPELLINGS = [
  ["in another case", "Clips", "clips", "the temp volume tells case apart"],
  [
    "in another Unicode form",
    KOREAN.normalize("NFC"),
    KOREAN.normalize("NFD"),
    "the temp volume tells Unicode forms apart",
  ],
] as const;

for (const [spelling, registered, opened, apart] of SPELLINGS) {
  const label = `a workspace registered ${spelling} stays connected and keeps its one entry`;

  if (!findsAs(registered, opened)) {
    test.skip(`${label} (skipped: ${apart})`, () => {});
    continue;
  }

  it.live(label, () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const codex = yield* fakeCodexHome();
      const at = (folder: string) => join(codex.base, folder);

      yield* fs.makeDirectory(at(registered));
      yield* fs.writeFileString(join(at(registered), "cutfac.yaml"), "name: Test\n");
      yield* codex.seed(cutfacTable("cutfac-test", at(registered)));

      const opening = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        codex
          .provide(effect)
          .pipe(Effect.provideService(TempRoots, []), Effect.provide(Workspace.layer(at(opened))));

      const status = yield* opening(agentStatus());

      yield* opening(connectCodex(mcpLaunch({ command: "/opt/cutfac", args: [] }, at(opened))));

      expect(status[1]?.connected).toBe(true);
      expect(Object.keys(yield* codex.servers)).toEqual(["cutfac-test"]);
    }),
  );
}
