import { expect, test } from "bun:test";
import { join } from "node:path";

import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Schema } from "effect";

import { version } from "../package.json";
import { run } from "../src/core/process.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

const sourceCli = join(import.meta.dir, "../src/cli.ts");

for (const { args, expected } of [
  { args: ["--version"], expected: [version] },
  {
    args: ["--help"],
    expected: [
      "init",
      "serve",
      "mcp",
      "connect",
      "learn",
      "agent-setup",
      "codex-cleanup",
      "agents",
    ],
  },
  { args: ["mcp", "--help"], expected: ["--workspace"] },
]) {
  test(`cutfac ${args.join(" ")}`, () => {
    const result = Bun.spawnSync(["bun", sourceCli, ...args]);
    expect(result.exitCode).toBe(0);
    const output = result.stdout.toString();

    for (const name of expected) {
      if (args[0] === "--help") expect(output).toMatch(new RegExp(`^\\s+${name}\\s`, "m"));
      else expect(output).toContain(name);
    }
  });
}

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject));

it.live(
  "connect writes the source entry through a symlinked OpenCode config without replacing it",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-cli-" }));
      const home = join(root, "home");
      const cwd = join(root, "cwd");
      const target = join(home, "dotfiles", "opencode.json");
      const config = join(home, ".config", "opencode", "opencode.json");
      const sentinel = '{"project":"sentinel"}\n';
      yield* fs.makeDirectory(join(home, ".config", "opencode"), { recursive: true });
      yield* fs.makeDirectory(join(home, "dotfiles"), { recursive: true });
      yield* fs.makeDirectory(cwd, { recursive: true });
      yield* fs.writeFileString(join(cwd, "opencode.json"), sentinel);
      yield* fs.writeFileString(join(home, "opencode"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
      yield* fs.writeFileString(
        target,
        '{"theme":"system","mcp":{"servers":{"notes":{"type":"local","command":["notes"]}}}}\n',
      );
      yield* fs.symlink(target, config);
      const args = ["--no-env-file", sourceCli, "connect", "--agent", "opencode", "--json"];

      const { code, stdout, stderr } = yield* run(process.execPath, args, {
        cwd,
        env: { HOME: home, PATH: home, CUTFAC_DESKTOP_DATA: join(home, "app"), TMPDIR: home },
        extendEnv: false,
      });

      expect(code, stderr).toBe(0);
      const report = yield* decodeJson(stdout.trim());
      expect(report).toMatchObject({
        server: "cutfac-dev",
        results: expect.arrayContaining([
          { agent: "opencode", detected: true, connected: true, off: false },
        ]),
      });
      const saved = yield* decodeJson(yield* fs.readFileString(target));
      expect(saved).toMatchObject({
        theme: "system",
        mcp: {
          servers: {
            "cutfac-dev": {
              type: "local",
              command: [process.execPath, sourceCli, "mcp", "--agent", "opencode"],
              environment: { CUTFAC_MANAGED: "cutfac-dev" },
            },
            notes: { type: "local", command: ["notes"] },
          },
        },
      });
      expect(yield* fs.readLink(config)).toBe(target);
      expect(yield* fs.readFileString(join(cwd, "opencode.json"))).toBe(sentinel);
    }),
);
