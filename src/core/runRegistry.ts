import {
  Cause,
  type Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Layer,
  Option,
  PubSub,
  type Scope,
  Semaphore,
  Stream,
  Ref,
} from "effect";

import type { RunEvent } from "./agentParse.ts";
import { type Answer, type Approval, type Ask, answers, publicReplies } from "./approval.ts";
import { Conflict } from "./errors.ts";
import { type LiveRun, askVia, steerVia } from "./liveRun.ts";

export type Emit = (event: RunEvent) => Effect.Effect<void>;

/**
 * Runs a run's last record and the end event that reports it as one step a stop can't come
 * between. A stop that comes during it leaves the run to finish; one that recorded the run first
 * ends it as stopped instead.
 */
export type Settle = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

/**
 * Runs one request to the end, reporting progress through `emit` and putting what the agent asks
 * to the board through `ask`, and its last record and end event through `settle`. Never fails:
 * errors become events.
 */
export type Runner<I, R> = (
  input: I,
  emit: Emit,
  ask: Ask,
  ready: Deferred.Deferred<Steer>,
  settle: Settle,
) => Effect.Effect<void, never, R>;

export type Steer = (
  id: string,
  text: string,
  images: ReadonlyArray<string>,
) => Effect.Effect<boolean, Conflict>;

export interface ActiveRun<I> {
  readonly input: I;
  readonly steer: Steer;
  /** Still holds the key, but a stop or final save has already begun. */
  readonly ending?: true;
}

/** The first line of `text`, kept short enough for a status or an error line. */
export const firstLine = (text: string) => text.trim().split("\n")[0]?.slice(0, 200) ?? "";

export interface RunSubscription {
  /** What the latest run is about, if the key has had one since the server started. */
  readonly subject: Option.Option<string>;
  /** The latest run's events so far, then everything after, across later runs too. */
  readonly events: Stream.Stream<RunEvent>;
}

/** What a registry runs and how its runs are keyed. */
export interface RunSpec<I, R> {
  /** One run at a time per key, such as the item a request is on. */
  readonly key: (input: I) => string;
  /** What a run is about, sent to subscribers before its events. */
  readonly subject: (input: I) => string;
  /** Why a run cannot start while its key has one. */
  readonly busy: string;
  readonly runner: Runner<I, R>;
  /** Replies from the question card. The composer already records its own follow-ups. */
  readonly recordReplies?: (
    input: I,
    replies: ReadonlyArray<{ question: string; body: string }>,
    emit: Emit,
  ) => Effect.Effect<void, never, R>;
  /**
   * Runs before the key's run is interrupted, such as to mark it stopped on disk, so a late write
   * from the agent is refused. The run can't record or report its end meanwhile, while other keys'
   * runs go on. It must not call registry operations (emit, start, stop, and so on).
   */
  readonly stopping?: (input: I, reason: "stop" | "shutdown") => Effect.Effect<void, never, R>;
  /**
   * What the key has lined up after a run that finished its work, if anything. A run must take
   * itself out of the line when it starts, or it would be offered again.
   */
  readonly next?: (input: I) => Effect.Effect<Option.Option<I>, never, R>;
}

/** The runs of one kind, keyed by what they work on. */
export interface Runs<I> {
  readonly start: (input: I) => Effect.Effect<void, Conflict>;
  readonly active: (key: string) => Effect.Effect<Option.Option<ActiveRun<I>>>;
  /**
   * Interrupt the key's run; resolves once the agent is gone and the stop is recorded. False when
   * no run was working, including one that is recording or already reported its end, which the
   * stop leaves as it ended.
   */
  readonly stop: (key: string) => Effect.Effect<boolean>;
  /**
   * Answer what the key's run asked; false when it is no longer waiting on that request, as after
   * another answer, the agent taking it back, or the run's end, or when `answer` doesn't fit it,
   * as answers to questions on a tool.
   */
  readonly answer: (key: string, id: string, answer: Answer) => Effect.Effect<boolean>;
  /** Whether the key has a run that has not reported its end yet. */
  readonly isRunning: (key: string) => Effect.Effect<boolean>;
  readonly activeKeys: Effect.Effect<ReadonlyArray<string>>;
  /** The requests the key's run waits on the board to answer. */
  readonly pending: (key: string) => Effect.Effect<ReadonlyArray<Approval>>;
  /**
   * The key each time its run puts a request to the board or has one settled, so a view of every
   * key, such as the gallery, can look again without following each run.
   */
  readonly asks: Stream.Stream<string>;
  readonly subscribe: (key: string) => Effect.Effect<RunSubscription, never, Scope.Scope>;
  /**
   * Run `effect` while no other exclusive effect on the key runs, so a check and the start it
   * guards, or a stop and what follows it, are not cut in on.
   */
  readonly exclusive: <A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}

interface Channel<I> {
  readonly pubsub: PubSub.PubSub<RunEvent>;
  /** Takes turns between exclusive effects on the key. */
  readonly turns: Semaphore.Semaphore;
  subject: Option.Option<string>;
  events: Array<RunEvent>;
  /** The run the key is busy with; the events of any other are late and dropped. */
  live: LiveRun<I> | undefined;
}

const ENDINGS = new Set<RunEvent["type"]>(["done", "stopped", "error"]);

const crashMessage = (cause: Cause.Cause<never>) =>
  firstLine(Cause.pretty(cause)) || "The agent run crashed";

/** The end reported for a run whose fiber exits before it reported one. */
const endOf = (exit: Exit.Exit<void>, halted: boolean): RunEvent => {
  if (halted) return { type: "stopped" };

  if (Exit.isSuccess(exit)) return { type: "error", error: "The agent run ended without a result" };

  return Cause.hasInterrupts(exit.cause)
    ? { type: "stopped" }
    : { type: "error", error: crashMessage(exit.cause) };
};

/** A failed run in the log, so a log sent with feedback says what went wrong. */
const logFailure = (
  events: ReadonlyArray<RunEvent>,
  failure: Extract<RunEvent, { type: "error" }>,
) => {
  const started = events.find((event) => event.type === "start");
  const agent = started?.type === "start" ? started.agent : "The agent";

  return Effect.logWarning(`${agent} run failed: ${failure.error}`).pipe(
    Effect.annotateLogs({ signedOut: failure.signedOut === true }),
  );
};

/**
 * One run at a time per key. A run holds its key until it reports its end, not until its fiber
 * is gone, so the next one can start as soon as the board hears it ended. A board that connects
 * mid-run, or reloads, gets the latest run's events replayed before live ones. Persistent state
 * lives in the workspace, not here.
 */
export const makeRunRegistry = Effect.fnUntraced(function* <I, R>(spec: RunSpec<I, R>) {
  const context = yield* Effect.context<R>();
  const fibers = yield* FiberSet.make();
  const channels = new Map<string, Channel<I>>();
  const asked = yield* PubSub.unbounded<string>();
  // Recording an event and taking a snapshot for a new subscriber must not interleave, or a
  // subscriber would see an event twice or miss it.
  const lock = yield* Semaphore.make(1);
  const locked = lock.withPermits(1);
  const closing = yield* Ref.make(false);

  // Finalizers run last-in-first-out, so this stops live runs before the FiberSet above interrupts
  // them when the registry's scope closes. No run starts once `closing` is set under the lock;
  // each live one is then stopped as `stop` does, through its own `ending`.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const live = yield* locked(
        Effect.gen(function* () {
          yield* Ref.set(closing, true);

          return [...channels].flatMap(([key, channel]) =>
            channel.live === undefined ? [] : [{ key, run: channel.live }],
          );
        }),
      );

      yield* Effect.forEach(live, ({ key, run }) => halt(key, run, "shutdown"), { discard: true });
    }),
  );

  const channelFor = (key: string) =>
    locked(
      Effect.gen(function* () {
        const existing = channels.get(key);

        if (existing !== undefined) return existing;

        const created: Channel<I> = {
          pubsub: yield* PubSub.unbounded<RunEvent>(),
          turns: yield* Semaphore.make(1),
          subject: Option.none(),
          events: [],
          live: undefined,
        };

        channels.set(key, created);

        return created;
      }),
    );

  const report = (channel: Channel<I>, run: LiveRun<I>, event: RunEvent) =>
    locked(
      Effect.gen(function* () {
        if (channel.live !== run) return;

        if (ENDINGS.has(event.type)) {
          channel.live = undefined;
          run.ended = event.type;
          yield* Deferred.succeed(run.ready, () => Effect.succeed(false));
        }

        channel.events.push(event);
        const published = PubSub.publish(channel.pubsub, event);

        if (event.type === "error") yield* logFailure(channel.events, event);

        yield* published;
      }),
    );

  // A stop holds `ending` while it records the run, so the run reports its end after that.
  const emitTo =
    (channel: Channel<I>, run: LiveRun<I>): Emit =>
    (event) =>
      Effect.suspend(() =>
        !ENDINGS.has(event.type) || run.settling
          ? report(channel, run, event)
          : run.ending.withPermits(1)(report(channel, run, event)),
      );

  const settleFor =
    (run: LiveRun<I>): Settle =>
    (effect) =>
      run.ending.withPermits(1)(
        Effect.suspend(() => {
          if (run.halted) return Effect.interrupt;
          run.settling = true;

          return Effect.uninterruptible(effect).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                run.settling = false;
              }),
            ),
          );
        }),
      );

  // A run that finished its work hands the key to the next one lined up. One that failed or was
  // stopped leaves the line for the user, and nothing starts while another run holds the key.
  const startNext = (input: I, channel: Channel<I>) =>
    channel.turns.withPermits(1)(
      Effect.gen(function* () {
        if (spec.next === undefined || channel.live !== undefined) return;

        if (yield* locked(Ref.get(closing))) return;
        const next = yield* spec.next(input);

        if (Option.isSome(next)) yield* start(next.value).pipe(Effect.ignore);
      }),
    );

  // Every run reports one end: its own, or the one added here as its fiber exits, which can't be
  // interrupted and is "stopped" once a stop recorded the run. Once it has, this one is dropped,
  // such as the "stopped" of a stop that landed as the run finished.
  const supervise = (input: I, channel: Channel<I>, run: LiveRun<I>) => {
    const emit = emitTo(channel, run);

    const changed = PubSub.publish(asked, spec.key(input)).pipe(Effect.asVoid);
    const ask = askVia(emit, run, changed);

    const end = (exit: Exit.Exit<void>) =>
      run.ending.withPermits(1)(
        Effect.suspend(() => report(channel, run, endOf(exit, run.halted))),
      );

    return spec.runner(input, emit, ask, run.ready, settleFor(run)).pipe(
      Effect.onExit(end),
      Effect.ignoreCause,
      Effect.andThen(() => (run.ended === "done" ? startNext(input, channel) : Effect.void)),
      Effect.provideContext(context),
    );
  };

  const start = (input: I): Effect.Effect<void, Conflict> =>
    Effect.gen(function* () {
      const channel = yield* channelFor(spec.key(input));

      yield* locked(
        Effect.gen(function* () {
          if (yield* Ref.get(closing)) {
            return yield* new Conflict({ message: "The app is closing" });
          }

          if (channel.live !== undefined) return yield* new Conflict({ message: spec.busy });

          // The run's first event waits for this lock, so its fiber is known by then.
          const run: LiveRun<I> = {
            input,
            ready: yield* Deferred.make<Steer>(),
            fiber: undefined,
            ended: undefined,
            pending: new Map(),
            ending: yield* Semaphore.make(1),
            settling: false,
            halted: false,
          };

          channel.live = run;
          channel.subject = Option.some(spec.subject(input));
          channel.events = [];
          run.fiber = yield* FiberSet.run(fibers, supervise(input, channel, run));
        }),
      );
    });

  // Holding the run's `ending`, not the registry lock: the run can't record or report its end, so
  // its key stays busy until the stop is recorded, while runs on other keys go on. If the run ended
  // after it was read, leave the item to whatever is there; if a stop already recorded it, keep that.
  const halt = (key: string, run: LiveRun<I>, reason: "stop" | "shutdown") =>
    run.ending.withPermits(1)(
      Effect.gen(function* () {
        const fiber = run.fiber;

        if (channels.get(key)?.live !== run || fiber === undefined) return undefined;

        if (run.halted) return fiber;
        run.halted = true;

        if (spec.stopping !== undefined) {
          yield* spec.stopping(run.input, reason).pipe(Effect.provideContext(context));
        }

        return fiber;
      }),
    );

  const stop = (key: string) =>
    Effect.gen(function* () {
      const run = channels.get(key)?.live;

      // A run recording its end is past its work; leave it to report how it ended.
      if (run === undefined || run.settling) return false;

      // `start` sets a run's fiber under the lock. By the time this gets it, the run may have
      // ended and the line started the next one, which this stop was not asked to stop.
      const current = yield* locked(
        Effect.sync(() => channels.get(key)?.live === run && !run.settling),
      );

      if (!current) return false;

      // Once begun, a stop goes through, so no run is left marked stopped while it works on.
      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const fiber = yield* halt(key, run, "stop");

          if (fiber === undefined) return false;

          // Not holding `ending`: the run reports its stop through it.
          yield* Fiber.interrupt(fiber);

          return run.ended === "stopped";
        }),
      );
    });

  const answer = (key: string, id: string, choice: Answer) =>
    Effect.suspend(() => {
      const channel = channels.get(key);
      const run = channel?.live;
      const pending = run?.pending.get(id);

      if (
        channel === undefined ||
        run === undefined ||
        run.halted ||
        run.settling ||
        pending === undefined ||
        !answers(pending.approval, choice)
      ) {
        return Effect.succeed(false);
      }

      const replies = publicReplies(pending.approval, choice);

      if (spec.recordReplies === undefined || replies.length === 0)
        return Deferred.succeed(pending.answer, choice);

      // Only the winning answer runs this, before askVia settles the card and the agent resumes.
      const record = spec.recordReplies(run.input, replies, emitTo(channel, run));

      return Deferred.completeWith(
        pending.answer,
        record.pipe(Effect.provideContext(context), Effect.as(choice), Effect.uninterruptible),
      );
    });

  const isRunning = (key: string) => Effect.sync(() => channels.get(key)?.live !== undefined);

  const active = (key: string) =>
    Effect.sync(() => {
      const channel = channels.get(key);
      const run = channel?.live;

      if (channel === undefined || run === undefined) return Option.none<ActiveRun<I>>();

      const ending = run.halted || run.settling || Ref.getUnsafe(closing);

      return Option.some({
        input: run.input,
        steer: steerVia(emitTo(channel, run), run),
        ...(ending && { ending: true as const }),
      });
    });

  const pending = (key: string) =>
    Effect.sync(() =>
      [...(channels.get(key)?.live?.pending.values() ?? [])].map(({ approval }) => approval),
    );

  const subscribe = (key: string) =>
    Effect.gen(function* () {
      const channel = yield* channelFor(key);

      return yield* locked(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(channel.pubsub);
          const replay = [...channel.events];

          const result: RunSubscription = {
            subject: channel.subject,
            events: Stream.concat(
              Stream.fromIterable(replay),
              Stream.fromSubscription(subscription),
            ),
          };

          return result;
        }),
      );
    });

  const exclusive = <A, E, R2>(key: string, effect: Effect.Effect<A, E, R2>) =>
    Effect.flatMap(channelFor(key), (channel) => channel.turns.withPermits(1)(effect));

  const registry: Runs<I> = {
    start,
    active,
    stop,
    answer,
    isRunning,
    activeKeys: Effect.sync(() =>
      [...channels].flatMap(([key, channel]) => (channel.live === undefined ? [] : [key])),
    ),
    pending,
    asks: Stream.fromPubSub(asked),
    subscribe,
    exclusive,
  };

  return registry;
});

/** A layer for `service` that runs `spec`, one run per key. */
export const runsLayer = <Self, I, R>(service: Context.Key<Self, Runs<I>>, spec: RunSpec<I, R>) =>
  Layer.effect(service, makeRunRegistry(spec));
