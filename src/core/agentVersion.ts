import { Effect, Option, Semaphore } from "effect";

import { AgentLatest, homebrewInstall } from "./agentLatest.ts";
import { CommandFailed } from "./errors.ts";
import { realProgram, run, runChecked, which } from "./process.ts";
import { AGENTS, type AgentName, agentBinary } from "./schema.ts";

/**
 * The oldest release of each agent CLI that Cutfac's flags and output parsing are known to work
 * with. Newer releases are never held back; an older one only gets a warning, since the CLIs
 * change quickly and most of what Cutfac uses is old.
 */
export const MIN_AGENT_VERSION: Readonly<Record<AgentName, string>> = {
  // 2.1.257 added `permissions.blockReadsOutsideWorkingDirectories`, which an import run sets
  // through `--settings`. Every other flag Cutfac passes, such as `--effort xhigh`, `--session-id`
  // with `--resume`, `--allowedTools` and `--permission-prompt-tool stdio`, is older than that.
  claude: "2.1.257",
  // 0.128.0 has all of `codex app-server` that a run uses: ephemeral threads,
  // `approvalsReviewer`, `item/permissions/requestApproval`, MCP tool approvals asked as
  // elicitations, and a server's per-tool `approval_mode`. `codex debug models`, which the model
  // picker reads, is older.
  codex: "0.128.0",
  opencode: "2.4.5",
  antigravity: "1.6.0",
};

/** How each agent is named to the people reading a warning. */
export const AGENT_TITLE: Readonly<Record<AgentName, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

/** A three-part release number on its own, not a piece of an address or a longer number. */
const VERSION = /(?<![\d.])(\d+\.\d+\.\d+)(?!\d|\.\d)/;

export const parseAgentVersion = (output: string) =>
  Option.fromNullishOr(VERSION.exec(output)?.[1]);

/** Whether the release `version` is older than `minimum`. */
export const isOlderVersion = (version: string, minimum: string) =>
  Bun.semver.order(version, minimum) < 0;

const majorOf = (version: string) => version.split(".")[0];

/** An installed agent CLI, as it describes itself. */
export interface AgentRelease {
  readonly version: string;
  /** Where the program really lives, past the links that put it on PATH: it tells how it was installed. */
  readonly installedAt: string;
}

export const versionOf = (release: Option.Option<AgentRelease>) =>
  Option.getOrUndefined(Option.map(release, (known) => known.version));

/** The first Codex with `codex update`, which updates through whatever installed it. */
const CODEX_UPDATES_ITSELF = "0.126.0";

/** Codex's official installer, which also updates a copy it put there. */
export const CODEX_INSTALLER = "curl -fsSL https://chatgpt.com/codex/install.sh | sh";

/**
 * What to run to bring an installed agent up to date. A Homebrew install is upgraded as the cask or
 * formula it came from. Otherwise Claude Code updates itself, and so does Codex from 0.126.0; an
 * older Codex is updated through what installed it, as its own update notice says.
 */
function updateArgs(agent: AgentName, release: AgentRelease): readonly [string, ...string[]] {
  const brew = homebrewInstall(release.installedAt);

  if (Option.isSome(brew)) {
    return brew.value.kind === "cask"
      ? ["brew", "upgrade", "--cask", brew.value.name]
      : ["brew", "upgrade", brew.value.name];
  }

  if (agent === "opencode") return [agent, "upgrade"];

  if (agent === "antigravity") return ["agy", "update"];

  if (agent === "claude" || !isOlderVersion(release.version, CODEX_UPDATES_ITSELF)) {
    return [agent, "update"];
  }

  if (release.installedAt.includes("/.codex/packages/standalone/")) {
    return ["sh", "-c", CODEX_INSTALLER];
  }

  const manager = release.installedAt.includes("/.bun/") ? "bun" : "npm";

  return [manager, "install", "-g", "@openai/codex@latest"];
}

export function updateCommand(agent: AgentName, release: AgentRelease): string {
  const args = updateArgs(agent, release);

  return args[0] === "sh" ? CODEX_INSTALLER : args.join(" ");
}

/** What an agent older than the minimum should be told. */
export interface OutdatedAgent {
  /** The oldest release Cutfac supports. */
  readonly minimum: string;
  /** What to run in a terminal to update the agent. */
  readonly update: string;
}

export function outdatedAgent(
  agent: AgentName,
  release: Option.Option<AgentRelease>,
): Option.Option<OutdatedAgent> {
  const minimum = MIN_AGENT_VERSION[agent];

  return release.pipe(
    Option.filter((known) => isOlderVersion(known.version, minimum)),
    Option.map((known) => ({ minimum, update: updateCommand(agent, known) })),
  );
}

/** A newer release of an installed agent, and what to run to get it. */
export interface AgentUpdate {
  readonly latest: string;
  readonly update: string;
}

export function availableAgentUpdate(
  agent: AgentName,
  release: Option.Option<AgentRelease>,
  latest: Option.Option<string>,
): Option.Option<AgentUpdate> {
  if (Option.isNone(release) || Option.isNone(latest)) return Option.none();

  if (Option.isSome(outdatedAgent(agent, release))) return Option.none();

  if (majorOf(latest.value) !== majorOf(MIN_AGENT_VERSION[agent])) return Option.none();

  if (!isOlderVersion(release.value.version, latest.value)) return Option.none();

  return Option.some({ latest: latest.value, update: updateCommand(agent, release.value) });
}

/** What the user's agent is told when the installed `agent` is too old, for it to pass on. */
export const outdatedNotice = (agent: AgentName, version: string, outdated: OutdatedAgent) =>
  `${AGENT_TITLE[agent]} ${version} is older than ${outdated.minimum}, the oldest version Cutfac ` +
  `supports, so some things may not work. Ask the user to update it by running ` +
  `\`${outdated.update}\` in a terminal.`;

/** Asking for a version should not hold anything up; an agent that takes longer is skipped. */
const VERSION_TIMEOUT = "5 seconds";

const reportedVersion = (bin: string) =>
  run(bin, ["--version"]).pipe(
    Effect.map((result) =>
      result.code === 0 ? parseAgentVersion(result.stdout) : Option.none<string>(),
    ),
    Effect.timeoutOrElse({ duration: VERSION_TIMEOUT, orElse: () => Effect.succeedNone }),
    Effect.orElseSucceed(Option.none<string>),
  );

export const detectAgentRelease = (bin: string) =>
  Effect.zipWith(
    reportedVersion(bin),
    realProgram(bin),
    (version, installedAt): Option.Option<AgentRelease> =>
      Option.map(version, (known) => ({ version: known, installedAt })),
    { concurrent: true },
  );

export const installedRelease = (agent: AgentName) =>
  Effect.flatMap(which(agentBinary(agent)), (bin) =>
    Option.match(bin, { onNone: () => Effect.succeedNone, onSome: detectAgentRelease }),
  );

export const probeAgentVersion = Effect.fn("agentVersion.probe")(function* (
  agent: AgentName,
  bin: string,
) {
  const latestService = yield* AgentLatest;
  const installedAt = yield* realProgram(bin);

  const [version, latest] = yield* Effect.zipWith(
    reportedVersion(bin),
    latestService.latest(agent, installedAt),
    (foundVersion, foundLatest) => [foundVersion, foundLatest] as const,
    { concurrent: true },
  );

  const release = Option.map(version, (known) => ({ version: known, installedAt }));

  return {
    version: versionOf(release),
    outdated: Option.getOrUndefined(outdatedAgent(agent, release)),
    updateAvailable: Option.getOrUndefined(availableAgentUpdate(agent, release, latest)),
  };
});

/** One notice for each installed agent that is older than Cutfac supports. */
export const agentVersionNotices = Effect.fn("agentVersion.notices")(function* () {
  const found = yield* Effect.forEach(
    AGENTS,
    (agent) =>
      Effect.map(installedRelease(agent), (release) =>
        Option.toArray(
          Option.zipWith(release, outdatedAgent(agent, release), (known, outdated) =>
            outdatedNotice(agent, known.version, outdated),
          ),
        ),
      ),
    { concurrency: "unbounded" },
  );

  return found.flat();
});

/**
 * Why a run that ended well said nothing Cutfac could read, for the person who sees the failure.
 * An agent whose output changed is the likely cause, so an old one is told to update first.
 */
export function unreadableOutputMessage(
  agent: AgentName,
  release: Option.Option<AgentRelease>,
): string {
  const named = Option.match(release, {
    onNone: () => agent,
    onSome: (known) => `${agent} ${known.version}`,
  });

  const base = `Couldn't read ${named}'s output; Cutfac may need an update.`;

  return Option.match(outdatedAgent(agent, release), {
    onNone: () => base,
    onSome: (outdated) =>
      `${base} ${AGENT_TITLE[agent]} is older than ${outdated.minimum}; running \`${outdated.update}\` may fix it.`,
  });
}

const updateLock = Semaphore.makeUnsafe(1);

export const updateAgent = Effect.fn("agentVersion.update")(function* (agent: AgentName) {
  const release = yield* installedRelease(agent);

  if (Option.isNone(release)) {
    return yield* new CommandFailed({ message: "Could not check the installed version." });
  }

  if (Option.isNone(outdatedAgent(agent, release))) {
    const latestService = yield* AgentLatest;
    const latest = yield* latestService.latest(agent, release.value.installedAt);

    if (Option.isNone(availableAgentUpdate(agent, release, latest))) return;
  }

  const [program, ...args] = updateArgs(agent, release.value);
  const bin = yield* which(program);

  if (Option.isNone(bin))
    return yield* new CommandFailed({ message: `Could not find ${program}.` });

  yield* runChecked(bin.value, args).pipe(
    Effect.timeoutOrElse({
      duration: "5 minutes",
      orElse: () => Effect.fail(new CommandFailed({ message: "The update timed out." })),
    }),
  );
}, updateLock.withPermits(1));
