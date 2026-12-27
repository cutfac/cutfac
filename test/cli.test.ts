import { expect, test } from "bun:test";
import { join } from "node:path";

import { version } from "../package.json";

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
    const result = Bun.spawnSync(["bun", join(import.meta.dir, "../src/cli.ts"), ...args]);
    expect(result.exitCode).toBe(0);
    const output = result.stdout.toString();

    for (const name of expected) {
      if (args[0] === "--help") expect(output).toMatch(new RegExp(`^\\s+${name}\\s`, "m"));
      else expect(output).toContain(name);
    }
  });
}
