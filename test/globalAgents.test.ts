import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, FileSystem, Option, Schema } from "effect";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";

import { connectCommand } from "../src/connect.ts";
import { ConnectionReport } from "../src/core/agentConnections.ts";
import { AppData } from "../src/core/appData.ts";
import {
  CodexLockWait,
  codexLockPath,
  withCodexLock,
  withLockPath,
} from "../src/core/codexLock.ts";
import { connectionLockPath } from "../src/core/globalFiles.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ConnectionReport));

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-connect-" }));
  const file = `${home}/.claude.json`;
  const data = `${home}/app`;

  const provider = ConfigProvider.fromEnv({
    env: { HOME: home, PATH: home, CUTFAC_DESKTOP_DATA: data, TMPDIR: home },
  });

  yield* fs.writeFileString(`${home}/claude`, "", { mode: 0o700 });

  const run = (command: string) => {
    const cli = connectCommand({ command, args: ["/my checkout/src/cli.ts"] });
    const invoke = Command.runWith(cli, { version: "1" });

    const human = Effect.fnUntraced(function* (...args: string[]) {
      const index = (yield* TestConsole.logLines).length;

      const ok = yield* invoke(args).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, provider),
        Effect.isSuccess,
      );

      return { ok, lines: (yield* TestConsole.logLines).slice(index) };
    });

    const json = Effect.fnUntraced(function* (...args: string[]) {
      const { ok, lines } = yield* human("--json", ...args);
      const report = yield* decode(lines[0]);

      return { ...report, ok };
    });

    return { human, json };
  };

  const { human, json: cli } = run("/old/bun");

  return { fs, home, file, data, cli, human, app: run("/new/bun").json };
});

it.live(
  "status only detects; startup refreshes moved launches once and respects CLI off and notice dismissal",
  () =>
    Effect.gen(function* () {
      const { fs, file, data, cli, app } = yield* fixture;
      const status = yield* cli("--status");

      expect(status.results[0]).toMatchObject({ detected: true, connected: false });
      expect(status.command).toBe("/old/bun '/my checkout/src/cli.ts' connect");
      expect(yield* fs.exists(file)).toBe(false);
      expect(yield* fs.exists(data)).toBe(false);

      expect((yield* cli()).ok).toBe(true);
      expect(yield* fs.readFileString(file)).toContain("/old/bun");
      yield* fs.chmod(file, 0o640);
      expect((yield* app("--auto")).notice).toEqual(["claude"]);
      const updated = yield* fs.stat(file);

      expect(updated.mode & 0o777).toBe(0o640);
      expect(yield* fs.readFileString(file)).toContain("/new/bun");
      const unchanged = yield* app("--status");

      expect(unchanged).toMatchObject({ dismissed: false, notice: [] });
      expect(unchanged.onboarding).toBeUndefined();
      expect((yield* app("--dismiss")).dismissed).toBe(true);
      expect(yield* app("--auto")).toMatchObject({ dismissed: true, notice: [] });
      expect((yield* fs.stat(file)).ino).toEqual(updated.ino);

      expect((yield* cli("--agent", "claude", "--off")).ok).toBe(true);
      expect((yield* app("--auto")).results[0]).toMatchObject({ off: true, connected: false });
      expect(yield* fs.readFileString(file)).not.toContain("cutfac-dev");
    }),
);

it.live(
  "a blocked removal persists off until a successful on; unrelated collisions do not fail named actions",
  () =>
    Effect.gen(function* () {
      const { fs, home, file, cli, app } = yield* fixture;
      const other = `${home}/untouched`;

      yield* fs.writeFileString(other, "{}");
      yield* fs.link(other, file);
      expect((yield* cli("--agent", "claude", "--off")).ok).toBe(false);
      yield* fs.remove(file);
      yield* fs.writeFileString(file, "invalid-private-content");
      const blocked = yield* cli("--agent", "claude");

      expect(blocked.ok).toBe(false);
      expect(blocked.results[0]?.error).not.toContain("invalid-private-content");
      yield* fs.remove(file);
      expect((yield* app("--auto")).results[0]?.off).toBe(true);
      expect(yield* fs.exists(file)).toBe(false);

      yield* fs.makeDirectory(`${home}/.codex`);
      yield* fs.writeFileString(`${home}/codex`, "", { mode: 0o700 });
      yield* fs.writeFileString(`${home}/.codex/config.toml`, "[");
      const connected = yield* cli("--agent", "claude");

      expect(connected.ok).toBe(true);
      expect(connected.results[0]).toMatchObject({ off: false, connected: true });
      expect(connected.results.find(({ agent }) => agent === "codex")?.error).toBeDefined();
    }),
);

it.live(
  "onboarding records skipped agents before installation and suppresses the existing-profile notice",
  () =>
    Effect.gen(function* () {
      const { fs, home, app, cli } = yield* fixture;

      const confirmed = yield* app(
        "--selection",
        '[{"agent":"claude","enabled":true},{"agent":"codex","enabled":false}]',
      );

      expect(confirmed.ok).toBe(true);
      expect(confirmed.dismissed).toBe(true);
      yield* fs.writeFileString(`${home}/codex`, "", { mode: 0o700 });
      const refreshed = yield* cli("--auto");

      expect(refreshed.notice).toEqual([]);
      expect(refreshed.results.find(({ agent }) => agent === "codex")).toMatchObject({
        detected: true,
        off: true,
        connected: false,
      });
      expect(yield* fs.exists(`${home}/.codex/config.toml`)).toBe(false);
    }),
);

for (const kind of ["regular", "file", "folder"] as const)
  it.live(
    `a busy Codex config (${kind}) leaves the connection active but automatic refresh off`,
    () =>
      Effect.gen(function* () {
        const { fs, home, cli } = yield* fixture;
        const config = `${home}/.codex/config.toml`;
        const folder = `${home}/real-${kind}`;
        const target = kind === "regular" ? config : `${folder}/config.toml`;
        const link = kind === "file" ? config : `${home}/.codex`;

        yield* fs.writeFileString(`${home}/codex`, "", { mode: 0o700 });

        if (kind !== "regular") {
          yield* fs.makeDirectory(folder);
          yield* fs.writeFileString(target, "");

          if (kind === "file") yield* fs.makeDirectory(`${home}/.codex`);
          yield* fs.symlink(kind === "file" ? target : folder, link);
        }

        expect((yield* cli("--agent", "codex")).ok).toBe(true);

        const blocked = yield* withCodexLock(
          target,
          cli("--agent", "codex", "--off").pipe(Effect.provideService(CodexLockWait, 0)),
        );

        expect(blocked.ok).toBe(false);
        expect(blocked.results.find(({ agent }) => agent === "codex")).toMatchObject({
          off: true,
          connected: true,
          error: expect.stringMatching(/Could not lock .*config\.toml/),
        });

        const removed = yield* cli("--agent", "codex", "--off");

        expect(removed.ok).toBe(true);
        expect(removed.results.find(({ agent }) => agent === "codex")).toMatchObject({
          off: true,
          connected: false,
        });
        expect(yield* fs.readFileString(target)).not.toContain("cutfac-dev");

        if (kind !== "regular")
          expect(yield* fs.readLink(link)).toBe(kind === "file" ? target : folder);
      }),
  );

it.live("a Codex config symlink retargeted during lock acquisition refuses the edit", () =>
  Effect.gen(function* () {
    const { fs, home, cli } = yield* fixture;
    const link = `${home}/.codex/config.toml`;
    const a = `${home}/a.toml`;
    const b = `${home}/b.toml`;
    const aText = 'model = "a"\n';
    const bText = 'model = "b"\n';

    yield* fs.writeFileString(`${home}/codex`, "", { mode: 0o700 });
    yield* fs.makeDirectory(`${home}/.codex`);
    yield* fs.writeFileString(a, aText);
    yield* fs.writeFileString(b, bText);
    yield* fs.symlink(a, link);
    const lockA = yield* codexLockPath(a);

    const swapping: FileSystem.FileSystem = {
      ...fs,
      makeDirectory: (path, options) =>
        Effect.gen(function* () {
          const made = yield* fs.makeDirectory(path, options);

          if (path === lockA) {
            yield* fs.remove(link);
            yield* fs.symlink(b, link);
          }

          return made;
        }),
    };

    const result = yield* cli("--agent", "codex").pipe(
      Effect.provideService(FileSystem.FileSystem, swapping),
    );

    const codex = result.results.find(({ agent }) => agent === "codex");

    expect(result.ok).toBe(false);
    expect(codex?.error).toMatch(/changed/i);
    expect(codex?.error).toMatch(/try again/i);
    expect(yield* fs.readLink(link)).toBe(b);
    expect(yield* fs.readFileString(a)).toBe(aText);
    expect(yield* fs.readFileString(b)).toBe(bText);
  }),
);

it.live(
  "failed notice persistence reports the still-active connection and keeps the notice pending",
  () =>
    Effect.gen(function* () {
      const { fs, data, cli } = yield* fixture;

      expect((yield* cli("--agent", "claude")).ok).toBe(true);
      yield* fs.makeDirectory(`${data}/agent-connections.json`, { recursive: true });
      const failed = yield* cli("--dismiss");

      expect(failed).toMatchObject({ ok: false, dismissed: false });
      expect(failed.results[0]).toMatchObject({ connected: true, error: expect.any(String) });
    }),
);

it.live("default off leaves later installations eligible for automatic connection", () =>
  Effect.gen(function* () {
    const { fs, home, cli, human } = yield* fixture;
    const connected = yield* human();

    expect(connected.lines).toContain("claude: connected");
    expect(connected.lines).toContain("codex: not detected");
    expect(connected.lines.join("\n")).toContain("Restart");
    const disabled = yield* cli("--off");

    expect(disabled.ok).toBe(true);
    expect(disabled.results).toContainEqual({
      agent: "claude",
      detected: true,
      connected: false,
      off: true,
    });
    expect(disabled.results).toContainEqual({
      agent: "codex",
      detected: false,
      connected: false,
      off: false,
    });
    yield* fs.writeFileString(`${home}/codex`, "", { mode: 0o700 });
    expect((yield* cli("--auto")).notice).toEqual(["codex"]);
  }),
);

it.live("named on skips a missing binary, but named off records the choice", () =>
  Effect.gen(function* () {
    const { fs, home, cli, human } = yield* fixture;
    const skipped = yield* cli("--agent", "codex");

    expect(skipped.ok).toBe(true);
    expect(skipped.results).toContainEqual({
      agent: "codex",
      detected: false,
      connected: false,
      off: false,
    });
    expect(yield* fs.exists(`${home}/.codex/config.toml`)).toBe(false);
    expect((yield* cli("--agent", "codex", "--off")).results).toContainEqual({
      agent: "codex",
      detected: false,
      connected: false,
      off: true,
    });
    yield* fs.makeDirectory(`${home}/.codex`, { recursive: true });
    yield* fs.writeFileString(`${home}/.codex/config.toml`, "[");
    expect(yield* human("--agent", "codex")).toEqual({ ok: true, lines: ["codex: not detected"] });
  }),
);

it.live("all skips missing binaries on connect but disables even future installations on off", () =>
  Effect.gen(function* () {
    const { fs, home, cli } = yield* fixture;
    const enabled = yield* cli("--agent", "all");

    expect(enabled.ok).toBe(true);
    expect(enabled.results.filter((r) => r.connected).map((r) => r.agent)).toEqual(["claude"]);
    const disabled = yield* cli("--agent", "all", "--off");

    expect(disabled.ok).toBe(true);
    expect(disabled.results.filter((r) => r.off && !r.connected)).toHaveLength(4);
    yield* fs.writeFileString(`${home}/codex`, "", { mode: 0o700 });
    expect((yield* cli("--auto")).notice).toEqual([]);
    expect(yield* fs.exists(`${home}/.codex/config.toml`)).toBe(false);
  }),
);

it.live("connection mutations honor a lock in app data regardless of TMPDIR", () =>
  Effect.gen(function* () {
    const { fs, data, file, cli } = yield* fixture;
    const lock = yield* connectionLockPath.pipe(Effect.provideService(AppData, Option.some(data)));

    expect(lock).toBe(`${data}/agent-connections.lock`);
    yield* fs.makeDirectory(data);

    const blocked = yield* withLockPath(lock, lock, cli("--agent", "claude")).pipe(
      Effect.provideService(CodexLockWait, 0),
    );

    expect(blocked.ok).toBe(false);
    expect(blocked.results[0]?.error).toContain("Could not lock agent settings");
    expect(yield* fs.exists(file)).toBe(false);
  }),
);

it.live("a symlinked preferences file is rejected without writing", () =>
  Effect.gen(function* () {
    const { fs, home, data, cli } = yield* fixture;
    const target = `${home}/preferences.json`;
    const link = `${data}/agent-connections.json`;
    const original = '{"off":[],"dismissed":false}';

    yield* fs.makeDirectory(data);
    yield* fs.writeFileString(target, original);
    yield* fs.symlink(target, link);
    const status = yield* cli("--status");
    const result = yield* cli("--dismiss");

    expect(status.ok).toBe(false);
    expect(status.results[0]?.error).toContain("symbolic link");
    expect(result).toMatchObject({ ok: false, dismissed: false });
    expect(result.results[0]?.error).toContain("symbolic link");
    expect(yield* fs.readLink(link)).toBe(target);
    expect(yield* fs.readFileString(target)).toBe(original);
  }),
);

it.live("a symlinked connection lock is rejected", () =>
  Effect.gen(function* () {
    const { fs, home, data, cli } = yield* fixture;
    const target = `${home}/lock-target`;
    const link = `${data}/agent-connections.lock`;

    yield* fs.makeDirectory(data);
    yield* fs.makeDirectory(target);
    yield* fs.symlink(target, link);
    const result = yield* cli("--agent", "claude");

    expect(result.ok).toBe(false);
    expect(result.results[0]?.error).toContain("symbolic link");
    expect(yield* fs.readLink(link)).toBe(target);
    expect(yield* fs.readDirectory(target)).toEqual([]);
  }),
);

it.live("a linked app-data directory is rejected for preferences reads and mutations", () =>
  Effect.gen(function* () {
    const { fs, home, data, cli } = yield* fixture;
    const real = `${home}/real-app`;
    const preferences = `${real}/agent-connections.json`;
    const original = '{"off":[],"dismissed":false}';

    yield* fs.makeDirectory(real);
    yield* fs.writeFileString(preferences, original);
    yield* fs.symlink(real, data);
    const realLock = `${real}/agent-connections.lock`;
    const status = yield* cli("--status");

    const dismissed = yield* withLockPath(
      realLock,
      realLock,
      cli("--dismiss").pipe(Effect.provideService(CodexLockWait, 0)),
    );

    expect([status.ok, dismissed.ok]).toEqual([false, false]);
    expect(status.results[0]?.error).toContain("symbolic link");
    expect(dismissed.results[0]?.error).toContain("symbolic link");
    expect(dismissed.results[0]?.error).not.toContain("Could not lock");
    expect(yield* fs.readFileString(preferences)).toBe(original);
    expect(yield* fs.exists(`${real}/agent-connections.lock`)).toBe(false);
  }),
);

for (const args of [["--agent", "codex"], []]) {
  for (const failure of ["lock", "preferences"]) {
    it.live(
      `connect ${args.join(" ") || "(default)"} reports ${failure} failures without detected targets`,
      () =>
        Effect.gen(function* () {
          const { fs, home, data, human, cli } = yield* fixture;

          if (args.length === 0) yield* fs.remove(`${home}/claude`);
          yield* fs.makeDirectory(data);

          const lock = `${data}/agent-connections.lock`;

          const message =
            failure === "lock" ? "Could not lock agent settings" : "Check agent preferences";

          if (failure === "preferences")
            yield* fs.writeFileString(`${data}/agent-connections.json`, "{");
          const run = Effect.all([human(...args), cli(...args)]);

          const [output, json] = yield* failure === "lock"
            ? withLockPath(lock, lock, run).pipe(Effect.provideService(CodexLockWait, 0))
            : run;

          expect(output.ok).toBe(false);
          expect(output.lines).toContainEqual(expect.stringContaining(`codex: ${message}`));
          expect(json.ok).toBe(false);
          expect(json.results.find(({ agent }) => agent === "codex")).toMatchObject({
            detected: false,
            error: expect.stringContaining(message),
          });
        }),
    );
  }
}

it.live("onboarding retains the original collision and choices after later settings changes", () =>
  Effect.gen(function* () {
    const { fs, file, app, cli } = yield* fixture;

    const choices = [
      { agent: "claude", enabled: true },
      { agent: "codex", enabled: false },
    ] as const;

    yield* fs.writeFileString(file, '{"mcpServers":{"cutfac-dev":{"command":"other"}}}');
    const confirmed = yield* app("--selection", JSON.stringify(choices));

    expect(confirmed.ok).toBe(false);

    const onboarding = {
      choices,
      results: [
        {
          agent: "claude",
          detected: true,
          connected: false,
          off: false,
          error: expect.stringContaining("conflicting"),
        },
        { agent: "codex", detected: false, connected: false, off: true },
      ],
    } as const;

    expect(confirmed.onboarding).toEqual(onboarding);
    yield* fs.remove(file);

    for (const args of [["--status"], ["--auto"], ["--off"], [], ["--dismiss"]]) {
      const report = yield* cli(...args);

      expect(report.ok).toBe(true);
      expect(report.onboarding).toEqual(onboarding);
    }
  }),
);
