import {
  Array,
  Cause,
  Context,
  type Crypto,
  type Deferred,
  Effect,
  Option,
  Order,
  Predicate,
  Ref,
  Schedule,
} from "effect";

import { agentBin, agentInvocation } from "./agentCommand.ts";
import { runPermissions } from "./agentPermissions.ts";
import {
  type CliEntry,
  codexRunServers,
  codexServerName,
  mcpLaunch,
  runMcpConfig,
} from "./agents.ts";
import { converse, noteCompaction } from "./agentTurn.ts";
import type { Ask } from "./approval.ts";
import { newUuid } from "./crypto.ts";
import { EditMaterial } from "./editMaterial.ts";
import { buildEditPrompt, editImages } from "./editPrompt.ts";
import { editReply } from "./editReply.ts";
import { resolveEdit } from "./edits.ts";
import { baselineMillis, snapshotAfter } from "./editSnapshots.ts";
import { pendingVariants } from "./editVariants.ts";
import { beginEdit, waitingLine, waitingPick } from "./editWaiting.ts";
import { Conflict, type CutfacError } from "./errors.ts";
import { withItemLock } from "./itemLock.ts";
import { resolveFeedback, findFeedback, getItem, mutateItem, updateFeedback } from "./items.ts";
import { approvedClaudeServers, approvedCodexServers } from "./mcpApprovals.ts";
import { codexServers } from "./mcpServers.ts";
import { openCodeEnv } from "./openCode.ts";
import { isPlanning } from "./planningResult.ts";
import { finishPlanning } from "./planningStore.ts";
import type { RunToken } from "./runOwnership.ts";
import {
  type Emit,
  type RunSpec,
  type Runner,
  type Runs,
  type Steer,
  firstLine,
  runsLayer,
} from "./runRegistry.ts";
import type { AgentName, AgentPick, AgentRun, EditContext, ItemDoc } from "./schema.ts";
import { sourceHosts } from "./sources.ts";
import { styleCheckNeeded } from "./styleCheckStore.ts";
import { nowIso } from "./time.ts";
import { Workspace } from "./workspace.ts";
import { askingTrusted, requireTrust } from "./workspaceTrust.ts";

export interface RunInput extends AgentPick {
  readonly itemId: string;
  readonly feedbackId: string;
}

/** The request's context without the earlier run's "after" side, which a retry's result replaces. */
const withoutAfter = (context: EditContext | undefined): EditContext | undefined => {
  if (context === undefined || (context.after === undefined && context.afterRevision === undefined))
    return context;

  const { after: _after, afterRevision: _afterRevision, ...rest } = context;

  return rest;
};

/** A request with a run is no longer waiting for its turn; the run keeps its model and effort. */
const setRun = (itemId: string, feedbackId: string, run: AgentRun) =>
  mutateItem(itemId, (doc) =>
    updateFeedback(doc, itemId, feedbackId, (entry) => {
      const base = {
        ...entry,
        run,
        waiting: undefined,
        model: undefined,
        effort: undefined,
      };

      return run.status === "running" && entry.run?.id !== run.id
        ? { ...base, context: withoutAfter(entry.context) }
        : base;
    }),
  );

const byStart = Order.mapInput(Order.String, (run: AgentRun) => run.startedAt);

/** How many runs on the item in a row failed just before now, which the next failure adds to. */
const failedBefore = (doc: ItemDoc): number => {
  const runs = Array.getSomes(doc.feedback.map((entry) => Option.fromUndefinedOr(entry.run)));

  return Array.match(runs, {
    onEmpty: () => 0,
    onNonEmpty: (some) => {
      const latest = Array.max(some, byStart);

      return latest.status === "failed" ? (latest.failedInARow ?? 1) : 0;
    },
  });
};

/** Where a run stands, as each save of it says. */
type RunState = Pick<
  AgentRun,
  "status" | "reply" | "suggestion" | "error" | "signedOut" | "effortKeepsCache" | "interrupted"
>;

/** Saves the run as it stands now, with what every save of it carries. */
type RecordRun = (state: RunState) => ReturnType<typeof setRun>;

const saveSession = (itemId: string, agent: AgentName, sessionId: string | undefined) =>
  mutateItem(itemId, (doc) =>
    Effect.succeed({ ...doc, sessions: { ...doc.sessions, [agent]: sessionId } }),
  );

/**
 * The request is handled once its media changed or versions of it were saved, even if the agent
 * forgot resolve_feedback, unless resolving still needs a style frame check.
 */
const settleFeedback = Effect.fnUntraced(function* (input: RunInput, reply: string) {
  const { itemId, feedbackId } = input;
  const item = yield* snapshotAfter(itemId, feedbackId);
  const f = yield* findFeedback(item, feedbackId);

  if (f.status !== "open") return Option.fromUndefinedOr(f.run?.suggestion);
  const since = baselineMillis(f);

  const changed =
    pendingVariants(f) ||
    (f.context?.before === undefined
      ? item.media.some((m) => m.mtime > since)
      : f.context.after !== undefined);

  if (changed) {
    const mayResolve = yield* styleCheckNeeded(itemId, feedbackId).pipe(
      Effect.map((needed) => Option.isNone(needed)),
      Effect.orElseSucceed(() => false),
    );

    if (mayResolve) yield* resolveEdit(itemId, feedbackId, firstLine(reply) || "Edited by agent");
  }

  return Option.none<string>();
});

/**
 * The MCP servers the run loads: this workspace's, and the ones the user turned on in Setup. With
 * the CLI known, this workspace's server is always started for this root, so a copied or moved
 * workspace never acts on the one it came from.
 */
const runServers = Effect.fnUntraced(function* (
  cli: CliEntry | undefined,
  agent: AgentName,
  bin: string,
  token: RunToken,
) {
  const ws = yield* Workspace;
  const launch = cli === undefined ? undefined : mcpLaunch(cli, ws.root, token);

  if (agent === "opencode") return { openCodeLaunch: launch, env: yield* openCodeEnv };

  if (agent === "codex") {
    const ours = codexServerName(ws.config.name);
    const listed = yield* codexServers(bin);
    const kept = yield* approvedCodexServers(listed);

    return { codexConfig: codexRunServers(ours, launch, listed, kept) };
  }

  const approved = yield* approvedClaudeServers();

  return {
    mcpConfig: yield* runMcpConfig(launch, approved.servers),
    env: approved.env,
  };
});

const performEdit = Effect.fnUntraced(function* (
  cli: CliEntry | undefined,
  runId: string,
  input: RunInput,
  emit: Emit,
  record: RecordRun,
  ask: Ask,
  ready: Deferred.Deferred<Steer> | undefined,
  began: Ref.Ref<boolean>,
) {
  const { itemId, feedbackId, agent, model, effort } = input;
  const pick: AgentPick = { agent, model, effort };
  // Before anything can fail, so the board shows the run, and any error, on this request.
  yield* emit({ type: "start", subject: feedbackId, ...pick });
  // Claim the request before preparing material or doing anything that can fail.
  // Another process (an agent's MCP server) can hold the item's composition lock through a long
  // style check or publish; wait for it rather than fail the run.
  yield* withItemLock("composition", { id: itemId }, record({ status: "running" })).pipe(
    Effect.retry({
      schedule: Schedule.spaced("100 millis"),
      times: 600,
      while: Predicate.isTagged("Conflict"),
    }),
    Effect.catchTag("Conflict", () =>
      Effect.fail(
        new Conflict({ message: "Another edit is still being saved on this video. Try again." }),
      ),
    ),
  );
  const warnings = yield* (yield* EditMaterial).ready(itemId, feedbackId);
  yield* Effect.forEach(warnings, (warning) => Effect.logWarning(warning), { discard: true });
  // First write of the "before" side, once the material is ready.
  const { item, feedback: f } = yield* beginEdit(itemId, feedbackId);
  yield* Ref.set(began, true);
  const bin = yield* agentBin(agent);
  const trust = yield* requireTrust(agent);
  const prompt = yield* buildEditPrompt(item, f, agent);

  const servers = yield* runServers(cli, agent, bin, {
    item: itemId,
    request: feedbackId,
    run: runId,
  });

  const permissions = yield* runPermissions(agent);
  const images = yield* editImages(item, f);

  const { reply, failure, signedOut, effortKeepsCache } = yield* askingTrusted(
    trust,
    ask,
    (asking) =>
      converse({
        agent,
        stored: item.doc.sessions[agent],
        invocation: (session) =>
          Effect.succeed(
            agentInvocation(agent, {
              ...session,
              bin,
              prompt,
              ...servers,
              ...permissions,
              images,
              hosts: sourceHosts(item.doc.sources),
              model,
              effort,
            }),
          ),
        save: (sessionId) => saveSession(itemId, agent, sessionId),
        emit: (event) => {
          if (event.type !== "text") return emit(event);
          const { reply: text } = editReply(event.text);

          return text === "" ? Effect.void : emit({ type: "text", text });
        },
        ask: asking,
        ready,
      }),
  );

  const result = editReply(reply);

  if (failure !== undefined) {
    yield* record({
      status: "failed",
      error: failure,
      signedOut,
      reply: result.reply === "" ? undefined : result.reply,
      effortKeepsCache,
    });

    return yield* emit({ type: "error", error: failure, signedOut });
  }

  const planned =
    (isPlanning(f) || f.creative?.kind === "auto") &&
    (yield* finishPlanning(itemId, feedbackId, result.reply));

  if (planned) {
    const entry = yield* findFeedback(yield* getItem(itemId), feedbackId);

    if (entry.status === "open")
      yield* resolveFeedback(itemId, feedbackId, "Planning result saved");
  }

  const draft =
    planned || isPlanning(f) ? Option.none<string>() : yield* settleFeedback(input, result.reply);

  const completed = Option.isSome(draft) ? { ...result, suggestion: draft.value } : result;
  yield* record({ status: "done", ...completed, effortKeepsCache });
  yield* emit({ type: "done", ...completed });
});

/**
 * Run one edit request through the user's agent CLI, with `ask` taking what the agent asks
 * before a tool. Failures are recorded on the request and reported as an
 * `error` event; a stop keeps whatever the agent already wrote as the "after" side.
 */
export const runEdit = (cli: CliEntry | undefined) =>
  Effect.fn("agentRun.runEdit")(function* (
    input: RunInput,
    report: Emit,
    ask: Ask,
    ready?: Deferred.Deferred<Steer>,
  ) {
    const { itemId, feedbackId, agent, model, effort } = input;
    const startedAt = yield* nowIso;
    const runId = yield* newUuid;
    const host = process.pid;
    const owned = cli !== undefined;
    const began = yield* Ref.make(false);
    const { emit, compacted } = yield* noteCompaction(report);

    // Read before this run's first save replaces the run it retries.
    const before = yield* getItem(itemId).pipe(
      Effect.map((item) => failedBefore(item.doc)),
      Effect.orElseSucceed(() => 0),
    );

    const record: RecordRun = (state) =>
      Effect.gen(function* () {
        const finishedAt = state.status === "running" ? undefined : yield* nowIso;
        const failedInARow = state.status === "failed" ? before + 1 : undefined;

        const run = {
          id: runId,
          host,
          owned,
          agent,
          model,
          effort,
          startedAt,
          ...state,
          failedInARow,
          finishedAt,
        };

        return yield* setRun(itemId, feedbackId, { ...run, compacted: yield* compacted });
      });

    const recordFailure = (error: CutfacError) =>
      Effect.andThen(
        record({ status: "failed", error: error.message }).pipe(Effect.ignore({ log: true })),
        emit({ type: "error", error: error.message }),
      );

    const recordStop = Effect.gen(function* () {
      const item = yield* getItem(itemId);
      const run = (yield* findFeedback(item, feedbackId)).run;

      if (run === undefined || run.id !== runId) return;

      if (run.status === "done" || run.status === "failed") return;

      if (yield* Ref.get(began)) {
        yield* snapshotAfter(itemId, feedbackId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not save the result of a stopped run", Cause.pretty(cause)),
          ),
        );
      }

      const state: RunState =
        run.interrupted === true ? { status: "stopped", interrupted: true } : { status: "stopped" };

      yield* record(state);
    }).pipe(Effect.ignore({ log: true }));

    yield* performEdit(cli, runId, input, emit, record, ask, ready, began).pipe(
      Effect.catch(recordFailure),
      Effect.onInterrupt(() => recordStop),
    );
  });

/** The request on the item waiting longest for the board's agent. */
const nextWaiting = (input: RunInput) =>
  getItem(input.itemId).pipe(
    Effect.map((item) =>
      Option.map(Option.fromNullishOr(waitingLine(item.doc)[0]), (f): RunInput => ({
        itemId: input.itemId,
        feedbackId: f.id,
        ...waitingPick(f),
      })),
    ),
    Effect.tapError((error) => Effect.logWarning("Could not read the waiting line", error)),
    Effect.orElseSucceed(() => Option.none<RunInput>()),
  );

/** Edit requests: one run per item, about one request on it; the item's waiting line runs in turn. */
export const editRuns = <R>(
  runner: Runner<RunInput, R>,
): RunSpec<RunInput, R | Workspace | Crypto.Crypto> => ({
  key: (input) => input.itemId,
  subject: (input) => input.feedbackId,
  busy: "An agent is already working on this item",
  runner,
  recordReplies: ({ itemId, feedbackId }, replies, emit) =>
    Effect.gen(function* () {
      const at = yield* nowIso;

      const messages = yield* Effect.forEach(replies, (reply) =>
        Effect.map(newUuid, (id) => ({ id, at, ...reply })),
      );

      yield* mutateItem(itemId, (doc) =>
        updateFeedback(doc, itemId, feedbackId, (entry) => ({
          ...entry,
          followUps: [...(entry.followUps ?? []), ...messages],
        })),
      );

      for (const { id } of messages) yield* emit({ type: "follow-up", id });
    }).pipe(Effect.ignore({ log: true })),
  stopping: ({ itemId, feedbackId, agent, model, effort }, reason) =>
    Effect.gen(function* () {
      const at = yield* nowIso;

      yield* mutateItem(itemId, (doc) =>
        updateFeedback(doc, itemId, feedbackId, (entry) => {
          if (entry.run?.status === "running") {
            const stopped = { ...entry.run, status: "stopped" as const };

            return {
              ...entry,
              run: reason === "shutdown" ? { ...stopped, interrupted: true } : stopped,
            };
          }

          if (entry.waiting === undefined) return entry;

          const stopped = {
            agent,
            model,
            effort,
            status: "stopped" as const,
            startedAt: at,
            finishedAt: at,
          };

          return {
            ...entry,
            run: reason === "shutdown" ? { ...stopped, interrupted: true } : stopped,
            waiting: undefined,
            model: undefined,
            effort: undefined,
          };
        }),
      );
    }).pipe(Effect.asVoid, Effect.ignore({ log: true })),
  next: nextWaiting,
});

export class RunRegistry extends Context.Service<RunRegistry, Runs<RunInput>>()(
  "cutfac/RunRegistry",
) {
  /** `cli` is how agents start this CLI's MCP server, when the server knows it. */
  static readonly layer = (cli: CliEntry | undefined) =>
    runsLayer(RunRegistry, editRuns(runEdit(cli)));
}
