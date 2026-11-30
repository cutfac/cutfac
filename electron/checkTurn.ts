import { type Cause, Effect, Option, Queue, Ref, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import type { AgentInvocation } from "../src/core/agentCommand.ts";
import type { ParsedLine } from "../src/core/agentParse.ts";
import { commandOptions } from "../src/core/process.ts";

/** A turn that has not ended by now is stuck, not slow. */
export const TURN_TIMEOUT_SECONDS = 240;

/** What Cutfac made of one turn's output. */
export interface TurnReading {
  readonly sessionId: string | undefined;
  readonly reply: string;
  readonly error: string | undefined;
  /** The name of each tool call the parser saw. */
  readonly tools: ReadonlyArray<string>;
}

/** How a run reads each line of its agent's output, as `AgentInvocation.parse` does. */
export type LineParser = AgentInvocation["parse"];

export const UNREAD: TurnReading = { sessionId: undefined, reply: "", error: undefined, tools: [] };

export const nextReading = (reading: TurnReading, parsed: ParsedLine): TurnReading => ({
  sessionId: parsed.sessionId ?? reading.sessionId,
  reply: parsed.reply ?? reading.reply,
  error: parsed.error ?? reading.error,
  tools: [
    ...reading.tools,
    ...parsed.events.flatMap((event) => (event.type === "tool" ? [event.name] : [])),
  ],
});

/** The session, reply, error and tool calls `parse` finds in `lines`. */
export const readTurn = (parse: LineParser, lines: ReadonlyArray<string>, workspace?: string) =>
  lines.reduce((reading, line) => nextReading(reading, parse(line, workspace)), UNREAD);

export interface TurnOutput {
  readonly code: number;
  readonly lines: ReadonlyArray<string>;
  readonly reading: TurnReading;
  readonly stderr: string;
  readonly timedOut: boolean;
}

const encoder = new TextEncoder();

/**
 * Runs one turn as a board run does: each line read as it comes, what the agent waits on
 * answered on stdin, and stdin closed once the turn ends. Whatever the agent asks the user is
 * turned down, as nobody is there to answer.
 */
export const runTurn = Effect.fnUntraced(function* (invocation: AgentInvocation, cwd: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const stdin = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const send = (text: string) => Effect.asVoid(Queue.offer(stdin, encoder.encode(text)));
  const end = Effect.asVoid(Queue.end(stdin));
  const lines = yield* Ref.make<ReadonlyArray<string>>([]);
  const reading = yield* Ref.make(UNREAD);

  const take = Effect.fnUntraced(function* (line: string) {
    if (line.trim() === "") return;

    yield* Ref.update(lines, (all) => [...all, line]);

    const parsed = invocation.parse(line, cwd);
    const control = parsed.control;

    yield* Ref.update(reading, (now) => nextReading(now, parsed));

    if (control?.kind === "reply") yield* Effect.forEach(control.lines, send, { discard: true });

    if (control?.kind === "ask") yield* send(control.request.answer("deny"));

    if (parsed.ended === true) yield* end;
  });

  yield* send(invocation.stdin);

  const ran = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(invocation.command, invocation.args, {
          ...commandOptions({ cwd, stdin: Stream.fromQueue(stdin), env: invocation.env }),
        }),
      );

      const [, stderr, code] = yield* Effect.all(
        [
          handle.stdout.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.runForEach(take),
            Effect.andThen(end),
          ),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          Effect.map(handle.exitCode, Number),
        ],
        { concurrency: "unbounded" },
      );

      return { code, stderr };
    }),
  ).pipe(Effect.timeoutOption(`${TURN_TIMEOUT_SECONDS} seconds`));

  const output: TurnOutput = {
    code: Option.match(ran, { onNone: () => 1, onSome: ({ code }) => code }),
    lines: yield* Ref.get(lines),
    reading: yield* Ref.get(reading),
    stderr: Option.match(ran, { onNone: () => "", onSome: ({ stderr }) => stderr }),
    timedOut: Option.isNone(ran),
  };

  return output;
});
