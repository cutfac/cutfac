import { describe, expect, test } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { Context, Effect, Layer, Option } from "effect";

import { SIGN_IN_COMMAND } from "../src/core/agentReadiness.ts";
import { INSTALL_COMMAND, agentSetup, readiness } from "../src/core/agentSetup.ts";
import { MIN_AGENT_VERSION } from "../src/core/agentVersion.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(fakeAgents, BunServices.layer));

const NATIVE = "/Users/ada/.local/share/claude/versions/2.1.1";

/** A fake CLI that says its version, and answers everything else with `rest`. */
const answering = (version: string, rest: string) =>
  `if [ "$1" = "--version" ]; then echo '${version}'; exit 0; fi\n${rest}`;

/** A fake Claude Code whose `auth status` says it is signed in, and whose turns do `turn`. */
const claudeAnswering = (turn: string) =>
  answering(
    "99.0.0 (Claude Code)",
    `if [ "$1" = "auth" ]; then echo '{"loggedIn": true}'; exit 0; fi\n${turn}`,
  );

/**
 * A fake Codex whose `login status` says it is signed in, and whose app-server gives `answer` to
 * `account/read` and, like the real one, keeps running while its stdin is open.
 */
const codexAnswering = (answer: string) =>
  answering(
    "codex-cli 99.0.0",
    `if [ "$1" = "login" ]; then echo 'Logged in using ChatGPT'; exit 0; fi
while read -r line; do
  case "$line" in *account/read*) echo '{"id":2,"result":${answer}}' ;; esac
done\n`,
  );

const agyAnswering = (signedIn: boolean) =>
  answering(
    "agy 99.0.0",
    `[ "$*" = "login --status" ] || exit 99
exit ${signedIn ? 0 : 1}`,
  );

describe("what an installed agent needs", () => {
  test("an old release needs its update first, whatever its sign-in", () => {
    expect(
      readiness("claude", Option.some({ version: "2.1.1", installedAt: NATIVE }), false),
    ).toEqual({
      state: "outdated",
      version: "2.1.1",
      fix: "claude update",
    });
  });

  test("a signed-out agent needs its sign-in", () => {
    expect(
      readiness("codex", Option.some({ version: "99.0.0", installedAt: "/x/codex" }), false),
    ).toEqual({
      state: "signedOut",
      version: "99.0.0",
      fix: SIGN_IN_COMMAND.codex,
    });
  });

  test("an agent that can't say holds nothing up", () => {
    expect(readiness("claude", Option.none(), undefined)).toEqual({
      state: "ready",
      version: undefined,
    });
  });
});

describe("agents on this machine", () => {
  it.live("finds each agent's install, release and sign-in", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;

      yield* fakes.bin(
        "claude",
        answering(
          `${MIN_AGENT_VERSION.claude} (Claude Code)`,
          `echo '{"loggedIn": false, "authMethod": "none"}'\nexit 1\n`,
        ),
      );

      expect(yield* agentSetup()).toEqual([
        {
          agent: "claude",
          state: "signedOut",
          version: MIN_AGENT_VERSION.claude,
          fix: SIGN_IN_COMMAND.claude,
        },
        { agent: "codex", state: "missing", fix: INSTALL_COMMAND.codex },
        { agent: "opencode", state: "missing", fix: INSTALL_COMMAND.opencode },
        { agent: "antigravity", state: "missing", fix: INSTALL_COMMAND.antigravity },
      ]);
    }),
  );

  it.live("a Claude sign-in that says it works but no longer does needs signing in again", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;

      // What Claude Code 2.1.311 prints for the request once its session expired.
      yield* fakes.bin(
        "claude",
        claudeAnswering(
          `echo '{"type":"assistant","message":{"content":[]},"error":"authentication_failed"}'\n` +
            `echo '{"type":"result","subtype":"success","is_error":true,"result":"Failed to authenticate"}'\n` +
            "exit 1\n",
        ),
      );

      expect((yield* agentSetup())[0]).toEqual({
        agent: "claude",
        state: "signedOut",
        version: "99.0.0",
        fix: SIGN_IN_COMMAND.claude,
      });

      // And for it with a sign-in that works: the server turns the model down instead.
      yield* fakes.bin(
        "claude",
        claudeAnswering(
          `echo '{"type":"assistant","message":{"content":[]},"error":"model_not_found"}'\n` +
            `echo '{"type":"result","subtype":"success","is_error":true,"api_error_status":404}'\n` +
            "exit 1\n",
        ),
      );

      expect((yield* agentSetup())[0]?.state).toBe("ready");
    }),
  );

  it.live("a Codex sign-in that says it works but has no account behind it needs signing in", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;

      // As Codex 0.165.0 answers when OpenAI turns down the sign-in it has.
      yield* fakes.bin("codex", codexAnswering(`{"account":null,"requiresOpenaiAuth":true}`));

      expect((yield* agentSetup())[1]).toEqual({
        agent: "codex",
        state: "signedOut",
        version: "99.0.0",
        fix: SIGN_IN_COMMAND.codex,
      });

      yield* fakes.bin(
        "codex",
        codexAnswering(`{"account":{"type":"chatgpt"},"requiresOpenaiAuth":true}`),
      );

      expect((yield* agentSetup())[1]?.state).toBe("ready");

      // A model provider that needs no OpenAI sign-in has no account to find.
      yield* fakes.bin("codex", codexAnswering(`{"account":null,"requiresOpenaiAuth":false}`));

      expect((yield* agentSetup())[1]?.state).toBe("ready");
    }),
  );

  it.live("a signed-in agent is ready, and codex says so by its exit code", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;

      yield* fakes.bin("claude", answering("99.0.0 (Claude Code)", `echo '{"loggedIn": true}'\n`));
      yield* fakes.bin("codex", answering("codex-cli 99.0.0", "echo 'Logged in using ChatGPT'\n"));

      yield* fakes.bin(
        "opencode",
        answering("opencode v2.4.5", `[ "$1" = models ] && echo 'opencode/sample-free'`),
      );
      yield* fakes.bin("agy", agyAnswering(true));

      const setups = yield* agentSetup();

      expect(setups.map((setup) => setup.state)).toEqual(["ready", "ready", "ready", "ready"]);
      expect(setups.every((setup) => setup.fix === undefined)).toBe(true);
      expect(setups[3]).toEqual({ agent: "antigravity", state: "ready", version: "99.0.0" });
    }),
  );

  it.live("unsupported Antigravity releases are never asked to log in during discovery", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const ws = Context.get(yield* Layer.build(tempWorkspace()), Workspace);
      yield* fakes.bin("agy", answering("agy 1.5.29", `: > '${ws.root}/unexpected-probe'`));
      const setup = (yield* agentSetup())[3];
      expect(yield* ws.exists("unexpected-probe")).toBe(false);
      expect(setup).toMatchObject({ agent: "antigravity", state: "outdated", fix: "agy update" });
    }),
  );

  it.live("an Antigravity sign-in that the CLI rejects needs signing in", () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;

      yield* fakes.bin("agy", agyAnswering(false));

      expect((yield* agentSetup())[3]).toEqual({
        agent: "antigravity",
        state: "signedOut",
        version: "99.0.0",
        fix: SIGN_IN_COMMAND.antigravity,
      });
    }),
  );
});
