// @effect-diagnostics strictEffectProvide:off
import { describe, expect } from "bun:test";
import { join } from "node:path";

import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Ref, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { AgentLatest } from "../src/core/agentLatest.ts";
import { agentStatus } from "../src/core/agents.ts";
import { updateAgent } from "../src/core/agentVersion.ts";
import type { AgentName } from "../src/core/schema.ts";
import { agentRoutes } from "../src/server/agents.ts";
import { TEST_API_SEARCH } from "./boardApiLocation.ts";
import { testEffect } from "./effect.ts";
import { decodedOf, workspaceRoutes } from "./routeSupport.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");

const WebAgentStatus = await (async () => {
  try {
    Object.assign(globalThis, { location: { search: TEST_API_SEARCH } });

    const { AgentStatus } = await import("../web/src/api/workspace.ts");

    return AgentStatus;
  } finally {
    if (previousLocation === undefined) Reflect.deleteProperty(globalThis, "location");
    else Object.defineProperty(globalThis, "location", previousLocation);
  }
})();

const agentIt = testEffect(Layer.merge(tempWorkspace("Test"), fakeAgents));

const CASK_URL = "https://formulae.brew.sh/api/cask/codex.json";

const fakeHttp = (answer: (url: string) => Response) => {
  const asked: string[] = [];

  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      asked.push(url.href);

      return HttpClientResponse.fromWeb(request, answer(url.href));
    }),
  );

  return { client, asked };
};

const layerFor = (client: HttpClient.HttpClient) =>
  AgentLatest.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)));

/** An AgentLatest that answers the given releases and records which agents were asked. */
const latestService = (versions: Readonly<Partial<Record<AgentName, string>>>) => {
  const asked: AgentName[] = [];

  const service = AgentLatest.of({
    latest: (agent) => {
      asked.push(agent);

      return Effect.succeed(Option.fromNullishOr(versions[agent]));
    },
  });

  return { service, asked };
};

const answeringVersion = (version: string) =>
  `if [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi\nexit 1\n`;

describe("agent status and updates from the registry", () => {
  agentIt.live("GET /api/agents reuses a probe until refresh, connection or a failed update", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const { service, asked } = latestService({ claude: "2.1.400" });
      yield* fakes.bin("claude", answeringVersion("2.1.300 (Claude Code)"));

      const { send, sendJson } = yield* workspaceRoutes(
        agentRoutes({ command: "cutfac", args: [] }),
      ).pipe(Effect.provideService(AgentLatest, service));

      const read = (query = "") =>
        Effect.flatMap(send(`/api/agents${query}`), (response) =>
          decodedOf(Schema.Array(WebAgentStatus), response),
        );

      yield* read();
      yield* read();
      expect(asked).toEqual(["claude"]);
      yield* read("?fresh=1");
      expect(asked).toHaveLength(2);
      const connected = yield* sendJson("POST", "/api/agents/connect", { agent: "claude" });
      expect(connected.status).toBe(200);
      expect((yield* read()).find((entry) => entry.agent === "claude")?.connected).toBe(true);
      expect(asked).toHaveLength(3);

      const failed = yield* sendJson("POST", "/api/agents/update", { agent: "claude" });
      expect(failed.ok).toBe(false);
      const beforeRead = asked.length;
      yield* read();
      expect(asked).toHaveLength(beforeRead + 1);
    }),
  );

  agentIt.effect("an installed CLI with no version is retried after five seconds", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      yield* fakes.bin("claude", "exit 1");
      const { send } = yield* workspaceRoutes(agentRoutes(undefined));

      const read = Effect.gen(function* () {
        const statuses = yield* decodedOf(Schema.Array(WebAgentStatus), yield* send("/api/agents"));

        return statuses.find((entry) => entry.agent === "claude");
      });

      expect((yield* read)?.installed).toBe(true);
      yield* fakes.bin("claude", answeringVersion("2.1.300 (Claude Code)"));
      yield* TestClock.adjust("4 seconds");
      expect((yield* read)?.version).toBeUndefined();
      yield* TestClock.adjust("1 second");
      expect((yield* read)?.version).toBe("2.1.300");
    }),
  );

  agentIt.live("agentStatus offers an update unless the installed agent is outdated", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;

      yield* fakes.bin("claude", answeringVersion("2.1.300 (Claude Code)"));
      yield* fakes.bin("codex", answeringVersion("codex-cli 0.120.0"));

      const { service, asked } = latestService({ claude: "2.1.400", codex: "0.180.0" });

      const [claude, codex, opencode] = yield* agentStatus().pipe(
        Effect.provideService(AgentLatest, service),
      );

      expect(claude?.outdated).toBeUndefined();
      expect(claude?.updateAvailable).toEqual({ latest: "2.1.400", update: "claude update" });
      expect(codex?.outdated).toBeDefined();
      expect(codex?.updateAvailable).toBeUndefined();
      expect(opencode?.installed).toBe(false);
      expect(asked.toSorted()).toEqual(["claude", "codex"]);
    }),
  );

  agentIt.live("updateAgent runs the update command when a newer release is out", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const fs = yield* FileSystem.FileSystem;
      const marker = join(fakes.calls, "updated");

      yield* fakes.bin(
        "claude",
        `case "$1" in
  --version) echo "2.1.300 (Claude Code)" ;;
  update) touch "${marker}" ;;
  *) exit 1 ;;
esac`,
      );

      const { service, asked } = latestService({ claude: "2.1.400" });

      yield* updateAgent("claude").pipe(Effect.provideService(AgentLatest, service));

      expect(asked).toEqual(["claude"]);
      expect(yield* fs.exists(marker)).toBe(true);
    }),
  );

  agentIt.live("updateAgent does nothing when the installed release is the latest", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const fs = yield* FileSystem.FileSystem;
      const marker = join(fakes.calls, "updated");

      yield* fakes.bin(
        "claude",
        `case "$1" in
  --version) echo "2.1.400 (Claude Code)" ;;
  update) touch "${marker}" ;;
  *) exit 1 ;;
esac`,
      );

      const { service, asked } = latestService({ claude: "2.1.400" });

      yield* updateAgent("claude").pipe(Effect.provideService(AgentLatest, service));

      expect(asked).toEqual(["claude"]);
      expect(yield* fs.exists(marker)).toBe(false);
    }),
  );

  agentIt.live("updateAgent updates an outdated agent without asking the registry", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const fs = yield* FileSystem.FileSystem;
      const marker = join(fakes.calls, "updated");

      yield* fakes.bin("codex", answeringVersion("codex-cli 0.120.0"));
      yield* fakes.bin("npm", `touch "${marker}"\n`);

      const { service, asked } = latestService({ codex: "0.180.0" });

      yield* updateAgent("codex").pipe(Effect.provideService(AgentLatest, service));

      expect(asked).toEqual([]);
      expect(yield* fs.exists(marker)).toBe(true);
    }),
  );

  agentIt.live("agentStatus reads the Homebrew API through a symlinked cask install", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const fs = yield* FileSystem.FileSystem;
      const cask = join(fakes.dir, "Caskroom", "codex", "0.147.0");

      yield* fs.makeDirectory(cask, { recursive: true });
      yield* fs.writeFileString(
        join(cask, "codex"),
        `#!/bin/sh\n${answeringVersion("codex-cli 0.147.0")}`,
      );
      yield* fs.chmod(join(cask, "codex"), 0o755);
      yield* fs.symlink(join(cask, "codex"), join(fakes.dir, "bin", "codex"));

      const { client, asked } = fakeHttp(() => Response.json({ version: "0.180.0" }));
      const [, codex] = yield* agentStatus().pipe(Effect.provide(layerFor(client)));

      expect(codex?.version).toBe("0.147.0");
      expect(codex?.outdated).toBeUndefined();
      expect(codex?.updateAvailable).toEqual({
        latest: "0.180.0",
        update: "brew upgrade --cask codex",
      });
      expect(asked).toEqual([CASK_URL]);
    }),
  );

  agentIt.live("GET /api/agents decodes through the board's AgentStatus schema", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const { service } = latestService({ codex: "0.180.0" });

      yield* fakes.bin("codex", answeringVersion("codex-cli 0.147.0"));

      const { send } = yield* workspaceRoutes(agentRoutes(undefined)).pipe(
        Effect.provideService(AgentLatest, service),
      );

      const response = yield* send("/api/agents");
      const statuses = yield* decodedOf(Schema.Array(WebAgentStatus), response);
      const codex = statuses.find((status) => status.agent === "codex");

      expect(codex?.version).toBe("0.147.0");
      expect(codex?.outdated).toBeUndefined();
      expect(codex?.updateAvailable).toEqual({ latest: "0.180.0", update: "codex update" });
    }),
  );

  agentIt.live("a GET during an update probe is not joined by a later GET", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const marker = join(fakes.calls, "updated");

      yield* fakes.bin(
        "claude",
        `case "$1" in
  --version) if [ -f "${marker}" ]; then echo "2.1.400 (Claude Code)"; else echo "2.1.300 (Claude Code)"; fi ;;
  update) touch "${marker}" ;;
  *) exit 1 ;;
esac`,
      );

      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const calls = yield* Ref.make(0);

      const service = AgentLatest.of({
        latest: () =>
          Effect.gen(function* () {
            const count = yield* Ref.updateAndGet(calls, (total) => total + 1);

            if (count === 1) {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            }

            return Option.some("2.1.400");
          }),
      });

      const { send, sendJson } = yield* workspaceRoutes(agentRoutes(undefined)).pipe(
        Effect.provideService(AgentLatest, service),
      );

      const first = yield* Effect.forkScoped(send("/api/agents"));
      yield* Deferred.await(started);

      const updated = yield* sendJson("POST", "/api/agents/update", { agent: "claude" }).pipe(
        Effect.timeoutOption("2 seconds"),
      );

      expect(Option.isSome(updated)).toBe(true);

      const updatedStatuses = yield* decodedOf(
        Schema.Array(WebAgentStatus),
        Option.getOrThrow(updated),
      );

      const updatedClaude = updatedStatuses.find((status) => status.agent === "claude");

      expect(updatedClaude?.version).toBe("2.1.400");
      expect(updatedClaude?.updateAvailable).toBeUndefined();

      const second = yield* send("/api/agents").pipe(Effect.timeoutOption("2 seconds"));

      expect(Option.isSome(second)).toBe(true);

      const statuses = yield* decodedOf(Schema.Array(WebAgentStatus), Option.getOrThrow(second));
      const claude = statuses.find((status) => status.agent === "claude");

      expect(claude?.version).toBe("2.1.400");
      expect(claude?.updateAvailable).toBeUndefined();

      yield* Deferred.succeed(release, undefined);

      const early = yield* Fiber.join(first).pipe(Effect.timeoutOption("2 seconds"));

      expect(Option.isSome(early)).toBe(true);
    }),
  );
});
