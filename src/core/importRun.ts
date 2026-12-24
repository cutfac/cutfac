import { Context, Effect, Option } from "effect";

import { loadAcpImages } from "./acp.ts";
import { type SessionArgs, agentBin, claudeCommand, codexInvocation } from "./agentCommand.ts";
import {
  CLAUDE_MCP_TOOLS,
  MCP_READ_TOOLS,
  MCP_USER_ONLY_TOOLS,
  MCP_WRITE_TOOLS,
  type McpLaunch,
  claudeMcpTool,
  codexRunServers,
  codexServerKey,
  codexServerName,
  ourMcpConfig,
} from "./agents.ts";
import { type TurnResult, converse, noteCompaction } from "./agentTurn.ts";
import type { CodexPermissions } from "./codexProtocol.ts";
import { codexRunName } from "./codexRuns.ts";
import { Conflict, NotFound } from "./errors.ts";
import { freshPrompt, turnMessage } from "./importPrompts.ts";
import {
  type NewImport,
  type RunEnd,
  type TurnInput,
  beginTurn,
  closeImport,
  closeUnstarted,
  createImport,
  endTurn,
  getImport,
  importFiles,
  requireTurn,
  saveImportSession,
  settleInstalls,
} from "./imports.ts";
import type { ImportDoc } from "./importSchema.ts";
import { shortId } from "./items.ts";
import { type CodexListed, codexServers } from "./mcpServers.ts";
import { mediaKind } from "./media.ts";
import { openCodeEnv } from "./openCode.ts";
import { openCodeInvocation } from "./openCodeAcp.ts";
import { type ReferenceUpload, addReferences } from "./references.ts";
import { type Emit, type RunSpec, type Runner, type Runs, runsLayer } from "./runRegistry.ts";
import type { AgentName } from "./schema.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";
import { requireTrust } from "./workspaceTrust.ts";

/**
 * Until the user presses Allow the agent may only read; after, it may install and write. The
 * phase is enforced by what the agent CLI is allowed to run, not by asking the agent.
 */
export type ImportPhase = "read" | "install";

export const importPhase = (doc: ImportDoc): ImportPhase => (doc.allowed ? "install" : "read");

export interface ImportInput {
  readonly importId: string;
  /** The turn the run answers, already recorded on the import. */
  readonly turnId: string;
  /** How the agent starts this workspace's MCP server. */
  readonly server: McpLaunch;
}

const CLAUDE_READ_TOOLS = ["Read", "Glob", "Grep", "WebFetch", "WebSearch", "Skill", "ToolSearch"];

/**
 * After Allow: fetch a skill as it is published and put it in place, nothing that runs what it
 * fetched. Writes and edits are allowed inside the workspace only; programs such as `npx` are
 * left out because they run code.
 */
const CLAUDE_INSTALL_ALLOWED = [
  ...CLAUDE_READ_TOOLS,
  "Edit(./**)",
  "Bash(git clone:*)",
  "Bash(curl:*)",
  "Bash(mkdir:*)",
  "Bash(cp:*)",
  "Bash(mv:*)",
  "Bash(ls:*)",
  "Bash(unzip:*)",
  "Bash(tar:*)",
];

/**
 * What an import may never read, in either phase: credentials in the home folder and the
 * workspace's `.env` files. Newer Claude Code also closes everything outside the workspace;
 * these rules hold on older versions too, and for shell commands in the sandbox.
 */
const CLAUDE_READ_DENIED = [
  "~/.ssh/**",
  "~/.aws/**",
  "~/.config/gh/**",
  "~/.config/gcloud/**",
  "~/.gnupg/**",
  "~/.docker/**",
  "~/.kube/**",
  "~/.netrc",
  "~/.npmrc",
  "./.env",
  "./.env.*",
  "./**/.env",
  "./**/.env.*",
].map((path) => `Read(${path})`);

/**
 * Claude Code strips credentials such as API keys from the environment of the commands it runs, so
 * a command an import page talked it into cannot send them anywhere. Codex ignores it.
 */
const IMPORT_ENV = { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" };

/** Where skills are published, besides the link itself. */
const CODE_HOSTS = [
  "github.com",
  "*.github.com",
  "*.githubusercontent.com",
  "gitlab.com",
  "bitbucket.org",
  "codeberg.org",
  "huggingface.co",
];

/**
 * Claude's settings for an import turn. After Allow, shell commands run in Claude Code's sandbox:
 * they write only in the workspace (never its `.claude` settings, skills or hooks), reach only the
 * link's host and code hosts, and fail rather than run outside it.
 */
function claudeImportSettings(phase: ImportPhase, link: string | undefined): string {
  const permissions = { blockReadsOutsideWorkingDirectories: true };

  if (phase === "read") return JSON.stringify({ permissions });

  const host = link === undefined ? undefined : URL.parse(link)?.hostname;

  return JSON.stringify({
    permissions,
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      // Sandboxed commands still need an allow rule, so fetched code never runs.
      autoAllowBashIfSandboxed: false,
      network: {
        allowedDomains: host === undefined ? CODE_HOSTS : [...new Set([host, ...CODE_HOSTS])],
        // Refused rather than left waiting for an answer no one can give.
        strictAllowlist: true,
      },
    },
  });
}

/**
 * Claude's flags for an import of `link`, if it has one. `--tools` is what Claude can see at all, and
 * `--allowedTools` what it may use without asking, which a headless run cannot do. Only this
 * workspace's MCP server is loaded, so the user's other servers cannot act for it.
 */
export function claudeImportFlags(
  phase: ImportPhase,
  server: McpLaunch,
  link: string | undefined,
): string[] {
  const shared = [
    // Imports keep Cutfac's own mode, whatever the user chose for edits.
    "--permission-mode",
    "acceptEdits",
    "--settings",
    claudeImportSettings(phase, link),
    "--strict-mcp-config",
    "--mcp-config",
    ourMcpConfig(server),
  ];

  if (phase === "read") {
    return [
      "--tools",
      CLAUDE_READ_TOOLS.join(","),
      "--allowedTools",
      [...CLAUDE_READ_TOOLS, ...MCP_READ_TOOLS.map(claudeMcpTool)].join(","),
      "--disallowedTools",
      [...CLAUDE_READ_DENIED, ...MCP_WRITE_TOOLS.map(claudeMcpTool)].join(","),
      ...shared,
    ];
  }

  return [
    "--tools",
    [...CLAUDE_READ_TOOLS, "Write", "Edit", "Bash"].join(","),
    "--allowedTools",
    [...CLAUDE_INSTALL_ALLOWED, CLAUDE_MCP_TOOLS].join(","),
    "--disallowedTools",
    [...CLAUDE_READ_DENIED, ...MCP_USER_ONLY_TOOLS.map(claudeMcpTool)].join(","),
    ...shared,
  ];
}

/**
 * Codex's config for an import turn. Codex reads MCP servers only from its user config, so this
 * workspace's server is defined inline under `ours` and every other one Codex `listed` is switched
 * off, plugins' too, with apps, so nothing else can act for the agent.
 */
export function codexImportConfig(
  phase: ImportPhase,
  server: McpLaunch,
  ours: string,
  listed: ReadonlyArray<CodexListed>,
): string[] {
  const reading =
    phase === "read"
      ? [`${codexServerKey(ours)}.enabled_tools=${JSON.stringify(MCP_READ_TOOLS)}`]
      : ["sandbox_workspace_write.network_access=true"];

  return [...codexRunServers(ours, server, listed), ...reading, 'web_search="live"'];
}

/** Codex's config for an import turn in this workspace, from the servers Codex lists here. */
const importCodexConfig = Effect.fnUntraced(function* (
  phase: ImportPhase,
  server: McpLaunch,
  bin: string,
) {
  const ws = yield* Workspace;
  const listed = yield* codexServers(bin);
  const ours = yield* codexRunName(ws.root, codexServerName(ws.config.name), listed);

  return codexImportConfig(phase, server, ours, listed);
});

/**
 * How a Codex import turn may act: reading only, or then writing in the workspace with the network
 * on. It never asks, as an import has no one to answer.
 */
export const codexImportPermissions = (phase: ImportPhase): CodexPermissions => ({
  sandbox: phase === "read" ? "read-only" : "workspace-write",
  approvalPolicy: "never",
});

const ANTIGRAVITY_IMPORT_UNSUPPORTED =
  "Antigravity cannot run template imports yet because it does not enforce a read-only tool sandbox.";

const requireImportAgent = (agent: AgentName) =>
  agent === "antigravity"
    ? Effect.fail(new Conflict({ message: ANTIGRAVITY_IMPORT_UNSUPPORTED }))
    : Effect.void;

/** Start the agent on the turn and wait for its reply. */
const performTurn = Effect.fnUntraced(function* (input: ImportInput, emit: Emit) {
  const ws = yield* Workspace;
  const { importId, turnId, server } = input;
  const { doc } = yield* getImport(importId);
  const { agent } = doc;
  yield* requireImportAgent(agent);
  const turn = doc.turns.find((entry) => entry.id === turnId);

  if (turn === undefined) {
    return yield* new NotFound({ message: `No turn ${turnId} in import ${importId}` });
  }

  yield* emit({ type: "start", subject: turnId, agent });

  const bin = yield* agentBin(agent);
  yield* requireTrust(agent);
  const phase = importPhase(doc);
  const { owner } = importFiles(importId);
  const folder = yield* ws.abs(owner);

  const pictures =
    agent === "claude"
      ? []
      : yield* Effect.filter(
          (turn.attachments ?? []).filter((path) => Option.contains(mediaKind(path), "image")),
          (path) => ws.exists(`${owner}/${path}`),
        );

  const codexConfig = agent === "codex" ? yield* importCodexConfig(phase, server, bin) : [];

  const env = agent === "opencode" ? yield* openCodeEnv : IMPORT_ENV;
  const images = pictures.map((path) => `${folder}/${path}`);

  const preparedImages = agent === "opencode" ? yield* loadAcpImages(images) : undefined;

  // Without a session to resume, the prompt carries the conversation so far.
  const prompt = (session: SessionArgs) =>
    session.sessionId === undefined
      ? freshPrompt(doc, turn, folder)
      : turnMessage(doc, turn, folder);

  const invocation = (session: SessionArgs) => {
    const message = prompt(session);

    if (agent === "opencode")
      return openCodeInvocation({
        ...session,
        bin,
        env,
        prompt: message,
        preparedImages,
        openCodeLaunch: server,
        openCodeImport: phase,
      });

    const command =
      agent === "claude"
        ? claudeCommand(bin, message, claudeImportFlags(phase, server, doc.link), session)
        : codexInvocation({
            ...session,
            bin,
            prompt: message,
            codexConfig,
            codexPermissions: codexImportPermissions(phase),
            images,
          });

    return { ...command, env };
  };

  return yield* converse({
    agent,
    stored: doc.session,
    invocation: (session) => Effect.succeed(invocation(session)),
    save: (sessionId) => saveImportSession(importId, sessionId),
    emit,
  });
});

/** Record how a turn's run ended. A failure here must not hide how the run itself ended. */
const finishTurn = Effect.fnUntraced(function* (
  input: ImportInput,
  end: Omit<RunEnd, "finishedAt">,
) {
  const finishedAt = yield* nowIso;

  yield* endTurn(input.importId, input.turnId, { ...end, finishedAt }).pipe(
    Effect.ignore({ log: true }),
  );
});

/**
 * Run one recorded turn of an import through the user's agent CLI.
 * However the turn ends, what the agent installed is recorded before the turn is, so the board
 * sees both when it hears the run ended. Only the agent's part can be stopped; once it is over,
 * the turn is always recorded.
 */
export const runImportTurn = (input: ImportInput, report: Emit) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const settle = settleInstalls(input.importId).pipe(Effect.ignore({ log: true }));
      const { emit, compacted } = yield* noteCompaction(report);

      const finish = (end: Omit<RunEnd, "finishedAt" | "compacted">) =>
        Effect.flatMap(compacted, (done) => finishTurn(input, { ...end, compacted: done }));

      const { reply, failure, signedOut } = yield* restore(performTurn(input, emit)).pipe(
        Effect.catch((error) => Effect.succeed<TurnResult>({ reply: "", failure: error.message })),
        Effect.onInterrupt(() => Effect.andThen(settle, finish({ status: "stopped" }))),
      );

      yield* settle;

      if (failure !== undefined) {
        yield* finish({
          status: "failed",
          error: failure,
          signedOut,
          reply: reply === "" ? undefined : reply,
        });

        return yield* emit({ type: "error", error: failure, signedOut });
      }

      yield* finish({ status: "done", reply });
      yield* emit({ type: "done", reply });
    }),
  ).pipe(Effect.withSpan("importRun.runImportTurn"));

const BUSY = "An agent is already working on this import";

/** Imports: one run per import, about one turn of it. */
export const importRuns = <R>(runner: Runner<ImportInput, R>): RunSpec<ImportInput, R> => ({
  key: (input) => input.importId,
  subject: (input) => input.turnId,
  busy: BUSY,
  runner,
});

export class ImportRuns extends Context.Service<ImportRuns, Runs<ImportInput>>()(
  "cutfac/ImportRuns",
) {
  static readonly layer = runsLayer(ImportRuns, importRuns(runImportTurn));
}

/**
 * Record the user's message on the import, with the files they dropped on it kept in the import's
 * folder, then start the agent on it. The message is on the import before this returns, so the
 * board shows it at once.
 */
export const startTurn = Effect.fn("importRun.startTurn")(function* (
  importId: string,
  turn: TurnInput,
  server: McpLaunch,
  uploads: ReadonlyArray<ReferenceUpload> = [],
) {
  const runs = yield* ImportRuns;

  // A second reply waits here and is turned away before it is recorded.
  return yield* runs.exclusive(
    importId,
    Effect.gen(function* () {
      const { doc } = yield* getImport(importId);
      yield* requireImportAgent(doc.agent);

      if (yield* runs.isRunning(importId)) return yield* new Conflict({ message: BUSY });

      // Closing waits on the same lock, so a turn that can go now still can once its files are in.
      yield* requireTurn(doc, turn.kind);

      yield* agentBin(doc.agent);
      yield* requireTrust(doc.agent);

      const added =
        uploads.length === 0 ? [] : yield* addReferences(importFiles(importId), uploads);

      const sent = added.length === 0 ? turn : { ...turn, attachments: added };
      const begun = yield* beginTurn(importId, sent, yield* nowIso);
      const input: ImportInput = { importId, turnId: turn.id, server };

      yield* runs
        .start(input)
        .pipe(
          Effect.tapError((error) => finishTurn(input, { status: "failed", error: error.message })),
        );

      return begun;
    }),
  );
});

/** Stop the import's agent, if it is working; resolves once the stop is recorded. */
export const stopImport = Effect.fn("importRun.stopImport")(function* (importId: string) {
  const runs = yield* ImportRuns;

  return yield* runs.exclusive(importId, runs.stop(importId));
});

/**
 * Stop the import's agent, if it is working, and set the import aside before a reply can start
 * another.
 */
export const stopAndCloseImport = Effect.fn("importRun.stopAndCloseImport")(function* (
  importId: string,
) {
  const runs = yield* ImportRuns;

  return yield* runs.exclusive(
    importId,
    Effect.andThen(runs.stop(importId), closeImport(importId)),
  );
});

/**
 * Record a new import and start the agent on its link, or the brief, and the files the user gave
 * with it.
 */
export const startImport = Effect.fn("importRun.startImport")(function* (
  input: NewImport,
  server: McpLaunch,
  uploads: ReadonlyArray<ReferenceUpload> = [],
) {
  yield* requireImportAgent(input.agent);
  yield* agentBin(input.agent);
  yield* requireTrust(input.agent);
  const created = yield* createImport(input);
  const turn: TurnInput = { id: yield* shortId, kind: "start", body: created.doc.link ?? "" };

  return yield* startTurn(created.id, turn, server, uploads).pipe(
    // Files that could not be kept leave an import with no message; set it aside.
    Effect.tapError(() => closeUnstarted(created.id).pipe(Effect.ignore({ log: true }))),
  );
});
