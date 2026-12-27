import { expect, test } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, FileSystem, Option } from "effect";

import { AppData } from "../src/core/appData.ts";
import {
  approveExternalClient,
  defaultExternalAccessState,
  isClientApproved,
  normalizeControlClient,
  normalizeKnownAgent,
  preapproveExternalAgents,
  readExternalAccess,
  revokeExternalClient,
  setExternalAccessEnabled,
  toExternalAccessSnapshot,
  withApprovedClient,
  withoutPreapprovedAgents,
  withPreapprovedAgents,
} from "../src/core/externalAccess.ts";
import { type ConnectionRequest, globalAgents } from "../src/core/globalAgents.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

test("aliases identify known agents, preferring the launch name over the client name", () => {
  expect(normalizeKnownAgent(" CLAUDE-_Code ")).toEqual(Option.some("claude"));
  expect(normalizeKnownAgent("openAI  codex")).toEqual(Option.some("codex"));
  expect(normalizeKnownAgent("Open-Code")).toEqual(Option.some("opencode"));
  expect(normalizeKnownAgent("anti_gravity")).toEqual(Option.some("antigravity"));
  expect(normalizeKnownAgent("codex fork")).toEqual(Option.none());

  expect(
    normalizeControlClient({ agent: "ClaudeCode", client: { name: "Codex", version: " 1.2 " } }),
  ).toEqual({
    key: "claude",
    label: "Claude Code",
    agent: Option.some("claude"),
    version: Option.some("1.2"),
  });
  expect(normalizeControlClient({ agent: "wrapper", client: { name: "Codex CLI" } }).key).toBe(
    "codex",
  );
});

test("unrecognized clients keep a stable key and a printable display name, or fall back to unknown", () => {
  expect(
    normalizeControlClient({
      agent: "  MY   Editor ",
      client: { name: " Tool\0box\ud800 ", version: " \n " },
    }),
  ).toEqual({
    key: "client:my editor",
    label: "Toolbox",
    agent: Option.none(),
    version: Option.none(),
  });
  expect(normalizeControlClient({ client: { name: " My Editor " } }).key).toBe("client:my editor");
  expect(normalizeControlClient({ agent: " \t", client: { name: "\udfff\0" } })).toMatchObject({
    key: "unknown",
    label: "Unknown agent",
  });
  const long = "x".repeat(127);
  expect(normalizeControlClient({ agent: `${long}🎬` }).label).toBe(long);
});

test("preapproval refresh and disconnect never replace or revoke a user's decision", () => {
  const client = normalizeControlClient({ client: { name: "Claude Code" } });
  const automatic = withPreapprovedAgents(defaultExternalAccessState, ["claude", "codex"], 10);
  expect(isClientApproved(automatic, client)).toBe(true);
  const explicit = withApprovedClient(automatic, client, "user", 20);
  const refreshed = withPreapprovedAgents(explicit, ["claude", "codex"], 30);
  const disconnected = withoutPreapprovedAgents(refreshed, ["claude", "codex"]);

  expect(disconnected.approvedClients).toEqual([
    { key: "claude", label: "Claude Code", agent: "claude", source: "user", approvedAt: 20 },
  ]);
  expect(isClientApproved(disconnected, normalizeControlClient({ agent: "codex" }))).toBe(false);
});

it.effect("without app data reads default to enabled, but mutations cannot claim success", () =>
  Effect.gen(function* () {
    expect(toExternalAccessSnapshot(yield* readExternalAccess)).toEqual({
      enabled: true,
      approvedClients: [],
    });
    expect((yield* Effect.flip(setExternalAccessEnabled(false)))._tag).toBe("WorkspaceError");
  }),
);

it.live("simultaneous changes persist independently, and toggling access preserves approvals", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = `${yield* fs.makeTempDirectoryScoped()}/app`;
    const local = Effect.provideService(AppData, Option.some(dir));
    const client = normalizeControlClient({ client: { name: "Custom Editor" } });
    expect((yield* readExternalAccess.pipe(local)).externalAccessEnabled).toBe(true);

    yield* Effect.all([setExternalAccessEnabled(false), approveExternalClient(client, "user")], {
      concurrency: "unbounded",
    }).pipe(local);
    expect(toExternalAccessSnapshot(yield* readExternalAccess.pipe(local))).toStrictEqual({
      enabled: false,
      approvedClients: [
        {
          key: "client:custom editor",
          label: "Custom Editor",
          source: "user",
          approvedAt: expect.any(Number),
        },
      ],
    });
    yield* preapproveExternalAgents(["opencode"], { enableIfOff: true }).pipe(local);
    yield* revokeExternalClient(client.key).pipe(local);
    expect(toExternalAccessSnapshot(yield* readExternalAccess.pipe(local))).toMatchObject({
      enabled: true,
      approvedClients: [{ key: "opencode", source: "preapproved" }],
    });
  }),
);

it.live("corrupt or unrecognized settings are not treated as defaults or overwritten", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const file = `${dir}/external-access.json`;
    const local = Effect.provideService(AppData, Option.some(dir));

    for (const data of [
      "{",
      '{"externalAccessEnabled":false,"approvedClients":[],"unexpected":true}',
      '{"externalAccessEnabled":false,"approvedClients":[{"key":"a","label":"A","source":"user","approvedAt":1,"extra":true}]}',
    ]) {
      yield* fs.writeFileString(file, data);
      expect((yield* Effect.flip(readExternalAccess.pipe(local)))._tag).toBe("WorkspaceError");
      yield* Effect.flip(setExternalAccessEnabled(true).pipe(local));
      expect(yield* fs.readFileString(file)).toBe(data);
    }
  }),
);

it.live(
  "connecting and disconnecting sync approvals without enabling access or blocking config edits",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const dir = `${home}/app`;
      const local = Effect.provideService(AppData, Option.some(dir));
      const config = ConfigProvider.fromEnv({ env: { HOME: home, PATH: home } });

      const connect = (request: ConnectionRequest) =>
        globalAgents({ command: "/cutfac", args: [] }, request).pipe(
          local,
          Effect.provideService(ConfigProvider.ConfigProvider, config),
        );

      yield* fs.writeFileString(`${home}/claude`, "", { mode: 0o700 });
      yield* setExternalAccessEnabled(false).pipe(local);
      yield* connect({ mode: "on", target: "claude" });
      expect(toExternalAccessSnapshot(yield* readExternalAccess.pipe(local))).toMatchObject({
        enabled: false,
        approvedClients: [{ key: "claude", source: "preapproved" }],
      });
      yield* connect({ mode: "off", target: "claude" });
      expect((yield* readExternalAccess.pipe(local)).approvedClients).toEqual([]);

      yield* fs.writeFileString(`${dir}/external-access.json`, "{");
      const report = yield* connect({ mode: "on", target: "claude" });
      expect(report.results.find(({ agent }) => agent === "claude")?.connected).toBe(true);
    }),
);
