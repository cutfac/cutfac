// Each registry test builds an AgentLatest layer from its own fake HttpClient.
// @effect-diagnostics strictEffectProvide:off
import { describe, expect, test } from "bun:test";

import { Deferred, Duration, Effect, Fiber, Layer, Option, type Scope } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { AgentLatest } from "../src/core/agentLatest.ts";
import { type AgentRelease, availableAgentUpdate } from "../src/core/agentVersion.ts";
import type { AgentName } from "../src/core/schema.ts";
import { testEffect } from "./effect.ts";

const latestIt = testEffect(Layer.empty);

const NATIVE: Readonly<Record<AgentName, string>> = {
  claude: "/Users/ada/.local/share/claude/versions/2.1.1",
  opencode: "/Users/ada/.opencode/bin/opencode",
  codex: "/Users/ada/.codex/packages/standalone/releases/0.125.0-aarch64-apple-darwin/bin/codex",
  antigravity: "/Users/ada/.local/bin/agy",
};

const installed = (agent: AgentName, version: string): Option.Option<AgentRelease> =>
  Option.some({ version, installedAt: NATIVE[agent] });

describe("availableAgentUpdate", () => {
  test("offers a newer release and the command that updates to it", () => {
    expect(
      availableAgentUpdate("codex", installed("codex", "0.147.0"), Option.some("0.180.0")),
    ).toEqual(Option.some({ latest: "0.180.0", update: "codex update" }));
  });

  test("says nothing when the installed release is already the latest or newer", () => {
    expect(
      availableAgentUpdate("codex", installed("codex", "0.180.0"), Option.some("0.180.0")),
    ).toEqual(Option.none());
    expect(
      availableAgentUpdate("codex", installed("codex", "0.181.0"), Option.some("0.180.0")),
    ).toEqual(Option.none());
  });

  test("leaves a release older than Cutfac supports to the required update", () => {
    expect(
      availableAgentUpdate("codex", installed("codex", "0.120.0"), Option.some("0.180.0")),
    ).toEqual(Option.none());
  });

  test("needs both the installed and the latest release", () => {
    expect(availableAgentUpdate("codex", Option.none(), Option.some("0.180.0"))).toEqual(
      Option.none(),
    );

    expect(availableAgentUpdate("codex", installed("codex", "0.147.0"), Option.none())).toEqual(
      Option.none(),
    );
  });

  test("does not offer a release in the next major version", () => {
    expect(
      availableAgentUpdate("codex", installed("codex", "0.180.0"), Option.some("1.0.0")),
    ).toEqual(Option.none());
    expect(
      availableAgentUpdate("claude", installed("claude", "2.1.323"), Option.some("3.0.0")),
    ).toEqual(Option.none());
    expect(
      availableAgentUpdate("opencode", installed("opencode", "2.4.5"), Option.some("3.0.0")),
    ).toEqual(Option.none());
  });

  test("offers a newer release in the same major version", () => {
    expect(
      availableAgentUpdate("claude", installed("claude", "2.1.300"), Option.some("2.1.400")),
    ).toEqual(Option.some({ latest: "2.1.400", update: "claude update" }));
    expect(
      availableAgentUpdate("opencode", installed("opencode", "2.4.5"), Option.some("2.5.0")),
    ).toEqual(Option.some({ latest: "2.5.0", update: "opencode upgrade" }));
  });
});

type RegistryAgent = Exclude<AgentName, "antigravity">;

const RELEASE_URL: Readonly<Record<RegistryAgent, string>> = {
  claude: "https://registry.npmjs.org/@anthropic-ai/claude-code/latest",
  codex: "https://registry.npmjs.org/@openai/codex/latest",
  opencode: "https://registry.npmjs.org/@opencode/cli/latest",
};

const CASK_PATH = "/opt/homebrew/Caskroom/codex/0.147.0/codex";

const CASK_URL = "https://formulae.brew.sh/api/cask/codex.json";

const FORMULA_PATH = "/opt/homebrew/Cellar/opencode/2.4.5/bin/opencode";

const FORMULA_URL = "https://formulae.brew.sh/api/formula/opencode.json";

const OPENCODE_V2_PATH = "/opt/homebrew/Cellar/opencode-v2/2.5.0/bin/opencode";

const OPENCODE_V2_URL = "https://opencode.ai/update/api/latest/cli/homebrew";

const agentNames: ReadonlyArray<RegistryAgent> = ["claude", "codex", "opencode"];

type Reply = Response | "network" | "hang";

/** An HttpClient that answers each request with `answer` and records the URLs asked. */
const fakeHttp = (answer: (url: string, count: number) => Reply) => {
  const asked: string[] = [];

  const client = HttpClient.make((request, url) =>
    Effect.suspend(() => {
      const count = asked.filter((href) => href === url.href).length;
      asked.push(url.href);
      const reply = answer(url.href, count);

      if (reply === "network")
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
        );

      if (reply === "hang") return Effect.never;

      return Effect.succeed(HttpClientResponse.fromWeb(request, reply));
    }),
  );

  return { client, asked };
};

const layerFor = (client: HttpClient.HttpClient) =>
  AgentLatest.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)));

const withLatest = <A, E>(
  client: HttpClient.HttpClient,
  body: Effect.Effect<A, E, AgentLatest | Scope.Scope>,
) => body.pipe(Effect.provide(layerFor(client)));

const latestOf = (agent: AgentName, installedAt?: string) =>
  Effect.gen(function* () {
    const latest = yield* AgentLatest;

    return yield* latest.latest(agent, installedAt);
  });

const answersFor = (versions: Readonly<Record<RegistryAgent, string>>) => (url: string) => {
  const agent = agentNames.find((name) => RELEASE_URL[name] === url);

  return Response.json({ version: agent === undefined ? "" : versions[agent] });
};

describe("AgentLatest", () => {
  latestIt.effect("asks each agent's npm registry endpoint and reads its latest version", () =>
    Effect.gen(function* () {
      const versions: Readonly<Record<RegistryAgent, string>> = {
        claude: "2.1.400",
        codex: "0.180.0",
        opencode: "2.5.0",
      };

      const { client, asked } = fakeHttp(answersFor(versions));

      const values = yield* withLatest(
        client,
        Effect.forEach(agentNames, (agent) => latestOf(agent), { concurrency: "unbounded" }),
      );

      expect(values).toEqual(agentNames.map((agent) => Option.some(versions[agent])));
      expect(asked.toSorted()).toEqual(agentNames.map((agent) => RELEASE_URL[agent]).toSorted());
    }),
  );

  latestIt.effect("reads the CLI release rather than the IDE from Antigravity's feed", () =>
    Effect.gen(function* () {
      const { client, asked } = fakeHttp(() =>
        Response.json({ latest: { ide: { version: "2.0.0" }, cli: { version: "1.5.30" } } }),
      );

      const value = yield* withLatest(client, latestOf("antigravity", NATIVE.antigravity));

      expect(asked).toEqual(["https://antigravity.google/api/releases.json"]);
      expect(value).toEqual(Option.some("1.5.30"));
    }),
  );

  latestIt.effect("reads the latest version from a Homebrew cask", () =>
    Effect.gen(function* () {
      const { client, asked } = fakeHttp(() => Response.json({ version: "0.180.0" }));

      const value = yield* withLatest(client, latestOf("codex", CASK_PATH));

      expect(value).toEqual(Option.some("0.180.0"));
      expect(asked).toEqual([CASK_URL]);
    }),
  );

  latestIt.effect("reads a Homebrew cask version with a build suffix", () =>
    Effect.gen(function* () {
      const { client, asked } = fakeHttp(() => Response.json({ version: "0.180.0,42" }));

      const value = yield* withLatest(client, latestOf("codex", CASK_PATH));

      expect(value).toEqual(Option.some("0.180.0"));
      expect(asked).toEqual([CASK_URL]);
    }),
  );

  for (const version of ["0.180.0-beta.1", "02.1.003"]) {
    latestIt.effect(`rejects a Homebrew cask version ${version}`, () =>
      Effect.gen(function* () {
        const { client, asked } = fakeHttp(() => Response.json({ version }));

        const value = yield* withLatest(client, latestOf("codex", CASK_PATH));

        expect(value).toEqual(Option.none());
        expect(asked).toEqual([CASK_URL]);
      }),
    );
  }

  latestIt.effect("reads the stable version from a Homebrew formula", () =>
    Effect.gen(function* () {
      const { client, asked } = fakeHttp(() => Response.json({ versions: { stable: "2.5.0" } }));

      const value = yield* withLatest(client, latestOf("opencode", FORMULA_PATH));

      expect(value).toEqual(Option.some("2.5.0"));
      expect(asked).toEqual([FORMULA_URL]);
    }),
  );

  latestIt.effect("reads the OpenCode tap formula from OpenCode's own update API", () =>
    Effect.gen(function* () {
      const { client, asked } = fakeHttp((url) =>
        url === FORMULA_URL
          ? Response.json({ versions: { stable: "2.5.0" } })
          : Response.json({ version: url === OPENCODE_V2_URL ? "2.6.7" : "2.5.1" }),
      );

      const values = yield* withLatest(
        client,
        Effect.gen(function* () {
          const latest = yield* AgentLatest;
          const tap = yield* latest.latest("opencode", OPENCODE_V2_PATH);
          const core = yield* latest.latest("opencode", FORMULA_PATH);
          const npm = yield* latest.latest("opencode", NATIVE.opencode);

          return [tap, core, npm] as const;
        }),
      );

      expect(values).toEqual([Option.some("2.6.7"), Option.some("2.5.0"), Option.some("2.5.1")]);
      expect(asked.toSorted()).toEqual(
        [OPENCODE_V2_URL, FORMULA_URL, RELEASE_URL.opencode].toSorted(),
      );
    }),
  );

  latestIt.effect("keeps npm and Homebrew lookups for the same agent apart", () =>
    Effect.gen(function* () {
      const { client, asked } = fakeHttp((url) =>
        Response.json({ version: url === CASK_URL ? "0.181.0" : "0.180.0" }),
      );

      const values = yield* withLatest(
        client,
        Effect.gen(function* () {
          const latest = yield* AgentLatest;
          const npm = yield* latest.latest("codex", NATIVE.codex);
          const cask = yield* latest.latest("codex", CASK_PATH);
          const npmAgain = yield* latest.latest("codex", NATIVE.codex);
          const caskAgain = yield* latest.latest("codex", CASK_PATH);

          return [npm, cask, npmAgain, caskAgain] as const;
        }),
      );

      expect(values).toEqual([
        Option.some("0.180.0"),
        Option.some("0.181.0"),
        Option.some("0.180.0"),
        Option.some("0.181.0"),
      ]);
      expect(asked.toSorted()).toEqual([RELEASE_URL.codex, CASK_URL].toSorted());
    }),
  );

  latestIt.effect("caches each agent's latest version for six hours", () =>
    Effect.gen(function* () {
      const versions: Readonly<Record<RegistryAgent, string>> = {
        claude: "2.1.400",
        codex: "0.180.0",
        opencode: "2.5.0",
      };

      const { client, asked } = fakeHttp(answersFor(versions));

      yield* withLatest(
        client,
        Effect.gen(function* () {
          const latest = yield* AgentLatest;

          for (const agent of agentNames) {
            expect(yield* latest.latest(agent)).toEqual(Option.some(versions[agent]));
            expect(yield* latest.latest(agent)).toEqual(Option.some(versions[agent]));
          }

          yield* TestClock.adjust("5 hours");

          for (const agent of agentNames) {
            expect(yield* latest.latest(agent)).toEqual(Option.some(versions[agent]));
          }
        }),
      );

      expect(asked).toHaveLength(agentNames.length);
    }),
  );

  latestIt.effect("deduplicates concurrent requests for the same agent", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const asked: string[] = [];

      const client = HttpClient.make((request, url) =>
        Effect.gen(function* () {
          asked.push(url.href);
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);

          return HttpClientResponse.fromWeb(request, Response.json({ version: "0.180.0" }));
        }),
      );

      const values = yield* withLatest(
        client,
        Effect.gen(function* () {
          const first = yield* Effect.forkScoped(latestOf("codex"));
          yield* Deferred.await(started);
          const second = yield* Effect.forkScoped(latestOf("codex"));
          yield* Effect.yieldNow;
          yield* Deferred.succeed(release, undefined);

          return yield* Effect.all([Fiber.join(first), Fiber.join(second)]);
        }),
      );

      expect(values).toEqual([Option.some("0.180.0"), Option.some("0.180.0")]);
      expect(asked).toEqual([RELEASE_URL.codex]);
    }),
  );

  latestIt.effect("fetches again after the six-hour TTL expires", () =>
    Effect.gen(function* () {
      const { client, asked } = fakeHttp((_url, count) =>
        Response.json({ version: count === 0 ? "0.180.0" : "0.181.0" }),
      );

      const values = yield* withLatest(
        client,
        Effect.gen(function* () {
          const latest = yield* AgentLatest;
          const before = yield* latest.latest("codex");
          yield* TestClock.adjust(Duration.minutes(6 * 60 + 1));
          const after = yield* latest.latest("codex");

          return [before, after] as const;
        }),
      );

      expect(values).toEqual([Option.some("0.180.0"), Option.some("0.181.0")]);
      expect(asked).toEqual([RELEASE_URL.codex, RELEASE_URL.codex]);
    }),
  );

  const failures: ReadonlyArray<readonly [string, (url: string, count: number) => Reply]> = [
    ["an HTTP error", () => Response.json({ version: "0.180.0" }, { status: 500 })],
    ["invalid JSON", () => new Response("not json")],
    ["a version that is not a release", () => Response.json({ version: "latest" })],
    ["a prerelease version", () => Response.json({ version: "0.180.0-beta.1" })],
    ["a version embedded in other text", () => Response.json({ version: "codex 99.0.0" })],
    ["a version with a leading zero", () => Response.json({ version: "02.1.003" })],
    ["a network failure", () => "network"],
  ];

  for (const [label, reply] of failures) {
    latestIt.effect(`degrades to none on ${label}`, () =>
      Effect.gen(function* () {
        const { client, asked } = fakeHttp(reply);
        const value = yield* withLatest(client, latestOf("codex"));

        expect(value).toEqual(Option.none());
        expect(asked).toEqual([RELEASE_URL.codex]);
      }),
    );
  }

  latestIt.effect("retries after the five-minute failure TTL expires", () =>
    Effect.gen(function* () {
      const { client, asked } = fakeHttp((_url, count) =>
        count === 0
          ? Response.json({ version: "0.170.0" }, { status: 500 })
          : Response.json({ version: "0.180.0" }),
      );

      const values = yield* withLatest(
        client,
        Effect.gen(function* () {
          const latest = yield* AgentLatest;
          const first = yield* latest.latest("codex");
          const second = yield* latest.latest("codex");
          yield* TestClock.adjust(Duration.seconds(5 * 60 + 1));
          const third = yield* latest.latest("codex");

          return [first, second, third] as const;
        }),
      );

      expect(values).toEqual([Option.none(), Option.none(), Option.some("0.180.0")]);
      expect(asked).toEqual([RELEASE_URL.codex, RELEASE_URL.codex]);
    }),
  );

  latestIt.effect("gives up after five seconds on a registry that never answers", () =>
    Effect.gen(function* () {
      const { client, asked } = fakeHttp(() => "hang");

      const value = yield* withLatest(
        client,
        Effect.gen(function* () {
          const latest = yield* AgentLatest;
          const pending = yield* Effect.forkScoped(latest.latest("codex"));
          yield* TestClock.adjust("5 seconds");

          return yield* Fiber.join(pending);
        }),
      );

      expect(value).toEqual(Option.none());
      expect(asked).toEqual([RELEASE_URL.codex]);
    }),
  );
});
