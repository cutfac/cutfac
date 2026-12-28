import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, FileSystem, Option } from "effect";

import { AppData } from "../src/core/appData.ts";
import { inspectClaudeAllowPreset, setClaudeAllowPreset } from "../src/core/claudeAllowPreset.ts";
import { globalAgents } from "../src/core/globalAgents.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-allow-" }));
  const data = `${home}/app`;
  const dir = `${home}/.claude`;
  const file = `${dir}/settings.json`;
  const provider = ConfigProvider.fromEnv({ env: { HOME: home, PATH: home } });

  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, provider),
      Effect.provideService(AppData, Option.some(data)),
    );

  const inspect = (packaged = false) => run(inspectClaudeAllowPreset({ packaged }));
  const set = (enable: boolean) => run(setClaudeAllowPreset(enable, { packaged: false }));
  const write = (text: string) => fs.writeFileString(file, text);
  const read = fs.readFileString(file);

  return { fs, home, data, dir, file, inspect, set, write, read, run };
});

it.live("inspection is passive and only recognizes the rule for this build", () =>
  Effect.gen(function* () {
    const { fs, dir, data, file, inspect, write } = yield* fixture;
    expect(yield* inspect()).toEqual({ path: file, rule: "mcp__cutfac-dev", enabled: false });
    expect(yield* fs.exists(dir)).toBe(false);
    yield* fs.makeDirectory(dir);
    yield* write('{"permissions":{"allow":["mcp__cutfac"]}}');
    expect((yield* inspect()).enabled).toBe(false);
    expect(yield* inspect(true)).toEqual({ path: file, rule: "mcp__cutfac", enabled: true });
    expect(yield* fs.exists(data)).toBe(false);
  }),
);

it.live("only explicit enable creates settings, and repeated changes leave the inode alone", () =>
  Effect.gen(function* () {
    const { fs, file, read, set } = yield* fixture;
    yield* set(false);
    expect(yield* fs.exists(file)).toBe(false);
    yield* set(true);
    expect(yield* read).toBe(
      '{\n  "permissions": {\n    "allow": [\n      "mcp__cutfac-dev"\n    ]\n  }\n}\n',
    );
    const original = yield* fs.stat(file);
    yield* set(true);
    expect((yield* fs.stat(file)).ino).toEqual(original.ino);
    yield* set(false);
    expect(yield* read).toContain('"allow": []');
    const disabled = yield* fs.stat(file);
    yield* set(false);
    expect((yield* fs.stat(file)).ino).toEqual(disabled.ino);
  }),
);

const inspectWithEnv = (env: Record<string, string>) =>
  inspectClaudeAllowPreset().pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
  );

it.live(
  "the preview respects CLAUDE_CONFIG_DIR and refuses a missing home without a fallback",
  () =>
    Effect.gen(function* () {
      const { home } = yield* fixture;

      const override = `${home}/custom`;
      expect((yield* inspectWithEnv({ CLAUDE_CONFIG_DIR: override })).path).toBe(
        `${override}/settings.json`,
      );
      expect((yield* Effect.flip(inspectWithEnv({})))._tag).toBe("GlobalFileError");
    }),
);

it.live("enable inserts only missing members and appends without reformatting sibling values", () =>
  Effect.gen(function* () {
    const { fs, dir, set, read, write } = yield* fixture;
    yield* fs.makeDirectory(dir);
    const sibling = '\n  "model" : "opus"\n}\n';
    yield* write(`{${sibling}`);
    yield* set(true);
    expect(yield* read).toBe(`{"permissions":{"allow":["mcp__cutfac-dev"]},${sibling}`);
    const deny = ' "deny": ["Bash(*)"] },';
    yield* write(`{"permissions":{${deny}${sibling}`);
    yield* set(true);
    expect(yield* read).toBe(`{"permissions":{"allow":["mcp__cutfac-dev"],${deny}${sibling}`);

    const start = '{"permissions":{"allow" : [';
    const end = `],${deny}${sibling}`;
    const values = '\r\n\t\t"Read(,])",\r\n\t\t"mcp__cutfac"';
    const original = `${start}${values}\r\n\t${end}`;
    yield* write(original);
    yield* set(true);
    expect(yield* read).toBe(`${start}${values},\r\n\t\t"mcp__cutfac-dev"\r\n\t${end}`);
    yield* set(false);
    expect(yield* read).toBe(original);
  }),
);

it.live(
  "removal handles duplicate and escaped rules without changing nested or similar entries",
  () =>
    Effect.gen(function* () {
      const { fs, dir, set, read, write } = yield* fixture;
      yield* fs.makeDirectory(dir);
      const target = '"mcp__cutfac-dev"';
      const nested = `{"keep":[${target}, "a,b"]}`;
      const other = '"mcp__cutfac-dev__edit"';
      const settings = (body: string) => `{"permissions":{"allow":[${body}],"deny":[${target}]}}\n`;
      yield* write(settings(`${target}, ${nested}, "mcp__cutfac-\\u0064ev", ${other}, ${target}`));
      yield* set(false);
      expect(yield* read).toBe(settings(`${nested}, ${other}`));
      yield* set(true);
      expect(yield* read).toBe(settings(`${nested}, ${other}, ${target}`));
    }),
);

it.live("inspection reports collisions and neither write direction overwrites them", () =>
  Effect.gen(function* () {
    const { fs, dir, set, inspect, read, write } = yield* fixture;
    yield* fs.makeDirectory(dir);

    for (const [text, reason] of [
      ["{", "not valid JSON"],
      ['{"permissions":{"allow":[],"\\u0061llow":[]}}', "not valid JSON"],
      ['{"permissions":null}', "must be a JSON object"],
      ['{"permissions":[]}', "must be a JSON object"],
      ['{"permissions":{"allow":"*"}}', "must be an array"],
    ] as const) {
      yield* write(text);
      expect((yield* inspect()).collision).toContain(reason);

      for (const enabled of [true, false]) {
        const error = yield* Effect.flip(set(enabled));
        expect(error._tag).toBe("GlobalFileError");
        expect(error.message).toContain(reason);
        expect(yield* read).toBe(text);
      }
    }
  }),
);

it.live("settings symlinks preview at the logical path and explicit edits keep the link", () =>
  Effect.gen(function* () {
    const { fs, home, dir, file, inspect, set } = yield* fixture;
    yield* fs.makeDirectory(dir);
    const target = `${home}/target.json`;
    yield* fs.writeFileString(target, '{"model":"opus"}\n');
    yield* fs.symlink(target, file);

    expect(yield* inspect()).toEqual({ path: file, rule: "mcp__cutfac-dev", enabled: false });
    yield* set(true);
    expect(yield* fs.readLink(file)).toBe(target);
    const updated = yield* fs.readFileString(target);
    expect(updated).toContain('"model":"opus"');
    expect(updated).toContain('"mcp__cutfac-dev"');
    expect((yield* inspect()).enabled).toBe(true);
  }),
);

it.live("connecting, onboarding and refreshing Claude never opt into tool permissions", () =>
  Effect.gen(function* () {
    const { fs, home, dir, file, read, write, run } = yield* fixture;
    yield* fs.writeFileString(`${home}/claude`, "", { mode: 0o700 });
    const cli = { command: "/bin/cutfac", args: [] };
    const connect = yield* run(globalAgents(cli, { mode: "on", target: "claude" }));
    expect(connect.results[0]).toMatchObject({ agent: "claude", connected: true });
    expect(yield* fs.exists(file)).toBe(false);
    yield* fs.makeDirectory(dir, { recursive: true });
    const original = '{"permissions":{"allow":["Read"]}}\n';
    yield* write(original);
    const selection = { mode: "selection", choices: [{ agent: "claude", enabled: true }] } as const;
    yield* run(globalAgents(cli, selection));
    const refresh = yield* run(globalAgents({ ...cli, command: "/new/cutfac" }, { mode: "auto" }));
    expect(refresh.results[0]).toMatchObject({ agent: "claude", connected: true });
    expect(yield* read).toBe(original);
  }),
);
