import {
  type Cause,
  Deferred,
  Effect,
  FiberMap,
  HashSet,
  Option,
  Queue,
  Ref,
  type Scope,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { type AgentInvocation, type SessionArgs, isSessionId } from "./agentCommand.ts";
import type { AgentControl, RunEvent } from "./agentParse.ts";
import { detectAgentRelease, unreadableOutputMessage } from "./agentVersion.ts";
import { type Ask, refuse } from "./approval.ts";
import { claudeMessage } from "./claudeStream.ts";
import { steerLine } from "./codexProtocol.ts";
import { newUuid } from "./crypto.ts";
import { Conflict, type CutfacError } from "./errors.ts";
import { commandOptions, spawnFailure, STOP_GRACE, tail } from "./process.ts";
import type { Emit, Steer } from "./runRegistry.ts";
import { type AgentName, agentBinary, isAcpAgent } from "./schema.ts";
import { Workspace } from "./workspace.ts";

/**
 * `emit`, keeping track of whether the agent compacted the conversation on the way, so the run's
 * record can say so once the streamed steps are gone.
 */
export const noteCompaction = (emit: Emit) =>
  Effect.map(Ref.make(false), (compacted) => ({
    emit: (event: RunEvent) =>
      Effect.andThen(
        event.type === "compaction" && event.state === "done"
          ? Ref.set(compacted, true)
          : Effect.void,
        emit(event),
      ),
    /** For the record: true once it has, left out until then. */
    compacted: Effect.map(Ref.get(compacted), (done) => done || undefined),
  }));

interface Progress {
  readonly reply: string;
  readonly error: string | undefined;
  readonly signedOut: boolean;
  readonly sessionMissing: boolean;
  /** The session the agent reported for this run. */
  readonly session: string | undefined;
  /** Whether any line gave a session or a reply, which says the output could be read at all. */
  readonly understood: boolean;
  /** Whether a change of effort alone keeps the conversation's prompt cache, once the agent says. */
  readonly effortKeepsCache: boolean | undefined;
}

interface Attempt extends Progress {
  readonly code: number;
  readonly stderr: string;
  /** The agent ended well but said nothing that could be read: its output has likely changed. */
  readonly unreadable: boolean;
}

/** Where a conversation keeps its session; `undefined` forgets it. */
export type SaveSession<R> = (sessionId: string | undefined) => Effect.Effect<void, CutfacError, R>;

const encoder = new TextEncoder();

/** What the agent reads on stdin, and how its requests get answered there. */
interface Input {
  readonly stdin: string | Stream.Stream<Uint8Array>;
  readonly begin: Effect.Effect<void>;
  readonly onControl: (control: AgentControl) => Effect.Effect<void>;
  /** Closes stdin once the agent has given its result, so it exits as it would in a terminal. */
  readonly end: (failed: boolean) => Effect.Effect<void>;
}

const unattendedInput = (stdin: string): Input => ({
  stdin,
  begin: Effect.void,
  onControl: () => Effect.void,
  end: () => Effect.void,
});

/**
 * Stdin for an agent that asks before a tool: the first line, then each answer `ask` gets, sent as
 * soon as it comes, and whatever the agent's own lines call for. A request the agent takes back is
 * no longer put to anyone.
 */
const attendedInput = Effect.fnUntraced(function* (
  first: string,
  ask: Ask,
  agent: AgentName,
  ready: Deferred.Deferred<Steer> | undefined,
): Effect.fn.Return<Input, never, Scope.Scope> {
  const lines = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const asking = yield* FiberMap.make<string>();
  const send = (line: string) => Queue.offer(lines, encoder.encode(line));

  const listen = (steer: Steer) =>
    ready === undefined ? Effect.void : Effect.asVoid(Deferred.succeed(ready, steer));

  // Claude can give the previous result before it replays a late message. Keep stdin open
  // for any questions the follow-up triggers.
  const unread = yield* Ref.make(HashSet.empty<string>());

  const begin =
    agent === "claude"
      ? listen((id, text) =>
          Effect.andThen(Ref.update(unread, HashSet.add(id)), send(claudeMessage(text, id))),
        )
      : Effect.void;

  // The item's exclusive send holds until Codex acknowledges this turn/steer.
  const pending = yield* Ref.make(Option.none<{ id: string; ack: Deferred.Deferred<boolean> }>());

  const settle = (accepted: boolean, id?: string) =>
    Effect.flatMap(
      Ref.get(pending),
      Option.match({
        onNone: () => Effect.void,
        onSome: (request) =>
          id === undefined || request.id === id
            ? Effect.asVoid(Deferred.succeed(request.ack, accepted))
            : Effect.void,
      }),
    );

  const close = Effect.andThen(Queue.end(lines), settle(false));

  const end = (failed: boolean) => {
    if (isAcpAgent(agent)) return Effect.andThen(close, FiberMap.clear(asking));

    return Effect.flatMap(Ref.get(unread), (waiting) =>
      failed || HashSet.size(waiting) === 0 ? close : Effect.void,
    );
  };

  yield* Effect.addFinalizer(() => close);

  yield* send(first);

  const onControl = (control: AgentControl): Effect.Effect<void> => {
    switch (control.kind) {
      case "turn":
        return listen((id, text, images) =>
          Effect.gen(function* () {
            const ack = yield* Deferred.make<boolean>();
            yield* Ref.set(pending, Option.some({ id, ack }));

            if (!(yield* send(steerLine(id, control.threadId, control.turnId, text, images))))
              return false;

            const accepted = yield* Deferred.await(ack).pipe(
              Effect.timeoutOrElse({
                duration: "10 seconds",
                orElse: () =>
                  Effect.fail(new Conflict({ message: "Codex did not confirm the message" })),
              }),
            );

            if (!accepted)
              return yield* new Conflict({
                message: "Codex could not accept that message. Try again.",
              });

            return true;
          }),
        );
      case "steered":
        return settle(control.accepted, control.id);
      case "replay":
        return Ref.update(unread, HashSet.remove(control.id));
      case "ask": {
        const { approval, answer } = control.request;

        const answered = Effect.flatMap(ask(approval), (a) => {
          const line = answer(a);

          return line === "" ? Effect.void : send(line);
        });

        return Effect.asVoid(FiberMap.run(asking, approval.id, answered));
      }

      case "cancel":
        return Effect.andThen(
          FiberMap.remove(asking, control.id),
          Effect.forEach(control.lines ?? [], send, { discard: true }),
        );
      case "reply":
        return Effect.forEach(control.lines, send, { discard: true });
    }
  };

  return { stdin: Stream.fromQueue(lines), begin, onControl, end };
});

/**
 * Spawn the agent, stream its stdout through `parse`, and save a resumable session as soon as it
 * is known so a stop or crash still leaves the next request in the same conversation. Closing the scope
 * (a stop) terminates the agent's whole process group, and takes back anything it still asks.
 */
const attemptAgent = Effect.fnUntraced(function* <R>(
  agent: AgentName,
  invocation: AgentInvocation,
  storedSession: string | undefined,
  conversation: Pick<Conversation<R>, "emit" | "save" | "ask" | "ready" | "track">,
) {
  const ws = yield* Workspace;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const { emit, save, ask = refuse } = conversation;

  const progress = yield* Ref.make<Progress>({
    reply: "",
    error: undefined,
    signedOut: false,
    sessionMissing: false,
    session: storedSession,
    understood: false,
    effortKeepsCache: undefined,
  });

  const onLine = Effect.fnUntraced(function* (input: Input, line: string) {
    const parsed = invocation.parse(line, ws.root);
    const { session } = yield* Ref.get(progress);

    if (agent !== "codex" && parsed.sessionId !== undefined && parsed.sessionId !== session) {
      yield* save(parsed.sessionId);
    }

    if (
      parsed.ended !== true &&
      (parsed.sessionId !== undefined || parsed.events.length > 0 || parsed.control?.kind === "ask")
    ) {
      yield* input.begin;
    }

    yield* Effect.forEach(parsed.events, emit, { discard: true });

    if (parsed.control !== undefined) yield* input.onControl(parsed.control);

    yield* Ref.update(progress, (state) => ({
      reply: parsed.reply ?? state.reply,
      error: parsed.error ?? state.error,
      signedOut: state.signedOut || parsed.signedOut === true,
      sessionMissing: state.sessionMissing || parsed.sessionMissing === true,
      session: parsed.sessionId ?? state.session,
      // Claude ends a resume of a session it doesn't have by echoing that session back, unread.
      understood:
        state.understood ||
        (!isAcpAgent(agent) && parsed.sessionId !== undefined && parsed.ended !== true) ||
        parsed.reply !== undefined,
      effortKeepsCache: parsed.effortKeepsCache ?? state.effortKeepsCache,
    }));

    if (parsed.ended === true) yield* input.end(parsed.error !== undefined);

    if (parsed.cancelled === true) return yield* Effect.interrupt;
  });

  const exit = yield* Effect.scoped(
    Effect.gen(function* () {
      const input =
        invocation.attended === true
          ? yield* attendedInput(invocation.stdin, ask, agent, conversation.ready)
          : unattendedInput(invocation.stdin);

      const command = ChildProcess.make(invocation.command, invocation.args, {
        ...commandOptions({ cwd: ws.root, stdin: input.stdin, env: invocation.env }),
        forceKillAfter: STOP_GRACE,
      });

      const handle = yield* spawner.spawn(command);

      // Descendants can hold stdout open after the agent exits. Revoke at exit, not at EOF.
      const exitCode =
        conversation.track === undefined
          ? handle.exitCode
          : Effect.scoped(Effect.andThen(conversation.track(handle.pid), handle.exitCode));

      // The spawner closes its stdin pump before killing the process group on scope exit.
      // Give it time to flush cancellation and EOF, even if the agent never finishes the turn.
      const cancel = Effect.gen(function* () {
        const lines = invocation.parse.cancel?.();

        if (lines === undefined || lines.length === 0) return;
        yield* input.onControl({ kind: "reply", lines });
        yield* input.end(true);
        yield* handle.exitCode.pipe(Effect.timeoutOption("500 millis"), Effect.ignore);
      });

      const [code, , stderr] = yield* Effect.all(
        [
          exitCode,
          handle.stdout.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.runForEach((line) => onLine(input, line)),
          ),
          isAcpAgent(agent)
            ? handle.stderr.pipe(Stream.runDrain, Effect.as(""))
            : handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.onInterrupt(() => cancel));

      return { stderr, code };
    }),
  ).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(spawnFailure(agentBinary(agent))(error)),
    ),
  );

  const read = yield* Ref.get(progress);

  // An exit code of 0 with nothing read is a change in the agent's output, not a quiet success.
  const unreadable = exit.code === 0 && read.error === undefined && !read.understood;

  const attempt: Attempt = {
    ...read,
    ...exit,
    error: unreadable
      ? unreadableOutputMessage(agent, yield* detectAgentRelease(invocation.command))
      : read.error,
    unreadable,
  };

  return attempt;
});

const failureOf = (agent: AgentName, attempt: Attempt) => {
  if (attempt.error !== undefined) return attempt.error;

  if (attempt.code === 0) return undefined;
  const detail = tail(attempt.stderr, 3);

  return detail === "" ? `${agent} exited with code ${attempt.code}` : detail;
};

/** One turn of a conversation. */
export interface Conversation<R> {
  readonly agent: AgentName;
  /** The session to resume, if there is one. */
  readonly stored: string | undefined;
  /** The command line for the turn; with no session to resume, the prompt must stand alone. */
  readonly invocation: (session: SessionArgs) => Effect.Effect<AgentInvocation, CutfacError, R>;
  readonly save: SaveSession<R>;
  readonly emit: Emit;
  /** Who answers what an attended agent asks; with no one, it is turned down. */
  readonly ask?: Ask | undefined;
  readonly ready?: Deferred.Deferred<Steer> | undefined;
  readonly track?: ((pid: number) => Effect.Effect<void, never, Scope.Scope>) | undefined;
}

export interface TurnResult {
  readonly reply: string;
  /** Why the turn failed, if it did. */
  readonly failure: string | undefined;
  readonly signedOut?: true | undefined;
  /** Whether a change of effort alone keeps the conversation's prompt cache, if the agent said. */
  readonly effortKeepsCache?: boolean | undefined;
}

/** Run one turn, starting a fresh session when the stored one is gone. */
export const converse = Effect.fnUntraced(function* <R>(conversation: Conversation<R>) {
  const { agent, stored, save } = conversation;

  const attempt = Effect.fnUntraced(function* (sessionId: string | undefined) {
    const newSessionId = yield* newUuid;
    const invocation = yield* conversation.invocation({ sessionId, newSessionId });

    return yield* attemptAgent(agent, invocation, sessionId, conversation);
  });

  // Older workspaces hold Codex thread IDs. Resuming one brings it back into the user's sidebar.
  const resumed =
    stored !== undefined &&
    ((agent === "claude" && isSessionId(stored)) ||
      (agent === "opencode" && /^ses_[a-zA-Z0-9_-]{1,128}$/.test(stored)) ||
      (agent === "antigravity" && /^[a-zA-Z0-9_-]{1,128}$/.test(stored)))
      ? stored
      : undefined;

  const first = yield* attempt(resumed);

  // A resumed session the agent no longer has fails before the agent says anything: start fresh.
  const staleSession =
    resumed !== undefined &&
    (!isAcpAgent(agent) || (first.sessionMissing && !first.signedOut)) &&
    !first.understood &&
    !first.unreadable &&
    failureOf(agent, first) !== undefined;

  const final = staleSession ? yield* Effect.andThen(save(undefined), attempt(undefined)) : first;

  const failure = failureOf(agent, final);

  const result: TurnResult = {
    reply: final.reply,
    failure,
    signedOut: (failure !== undefined && final.signedOut) || undefined,
    effortKeepsCache: final.effortKeepsCache,
  };

  return result;
});
