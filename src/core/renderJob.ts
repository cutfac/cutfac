import { Cause, Clock, Deferred, Effect, Exit, Option, Path, Ref, Schema } from "effect";

import { newUuid } from "./crypto.ts";
import { Conflict, type CutfacError, InvalidRequest } from "./errors.ts";
import { acquireLock } from "./fileLock.ts";
import { fileKey } from "./fileName.ts";
import { lockName } from "./itemOnDisk.ts";
import { checkItemId, getItem } from "./itemRead.ts";
import { ownerOf } from "./itemRevision.ts";
import type { RenderInput } from "./render.ts";
import type { Ended } from "./renderCommit.ts";
import { appendLog, plainLine, START_PROGRESS } from "./renderProgress.ts";
import {
  checkStop,
  discardRunning,
  ownsRender,
  readRender,
  RENDERS_DIR,
  RenderState,
  stopPath,
  writeRender,
} from "./renderState.ts";
import { sceneProgress } from "./sceneRender.ts";
import { startSequence } from "./scenes.ts";
import { Workspace } from "./workspace.ts";

export interface FilmControl {
  readonly guard: Effect.Effect<void, Conflict>;
  readonly progress: (state: RenderState) => Effect.Effect<void>;
}

const sameRender = Option.makeEquivalence(Schema.toEquivalence(RenderState));

export const prepareJob = Effect.fn("render.prepareJob")(function* (
  input: RenderInput,
  control?: FilmControl,
) {
  const ws = yield* Workspace;
  const path = yield* Path.Path;
  const { item, composition } = input;
  yield* checkItemId(item);
  const busy = new Conflict({ message: `${item} is already rendering` });
  const key = fileKey(yield* lockName(item));

  const lease = yield* acquireLock(`${RENDERS_DIR}/${key}.lock`).pipe(
    Effect.catchTag("LockBusy", () => Effect.fail(busy)),
  );

  const held = lease.check.pipe(
    Effect.catchTag("LockLost", () => Effect.fail(new Conflict({ message: "Render lock lost." }))),
  );

  const previous = yield* readRender(item);

  if (Option.exists(previous, (s) => s.status === "running")) return yield* busy;
  const source = yield* getItem(item);

  if (composition?.owner !== undefined && ownerOf(source) !== composition.owner)
    return yield* new Conflict({ message: "This video was replaced. Read it again." });

  if (control !== undefined && composition?.download !== undefined)
    return yield* new InvalidRequest({ message: "Render the current composition." });

  const given = input.cwd ?? "";
  const cwd = path.isAbsolute(given) ? ws.rel(given) : given;
  const absCwd = yield* ws.abs(cwd);

  const plan =
    input.scenes === undefined
      ? undefined
      : yield* startSequence(source, input.scenes, input.output);

  const initial: RenderState = {
    item,
    jobId: yield* newUuid,
    command: input.command,
    cwd,
    output: composition?.output ?? input.output,
    revision: composition?.revision,
    label: input.label,
    status: "running",
    first: source.media.length === 0,
    scene: plan === undefined ? undefined : sceneProgress(plan),
    progress: START_PROGRESS,
    startedAt: yield* Clock.currentTimeMillis,
    log: [],
    owner: process.pid,
  };

  const state = yield* Ref.make(initial);
  const done = yield* Deferred.make<RenderState>();
  const committed = yield* Ref.make(Option.none<Ended>());
  const commit = (ended: Ended) => Ref.set(committed, Option.some(ended));

  const owned = Effect.gen(function* () {
    yield* held;

    if (!(yield* ownsRender(initial)))
      return yield* new Conflict({ message: "This render is no longer current." });
  });

  // Once the output is published, no stop request or revoked guard can change how it ended.
  const check = Effect.gen(function* () {
    if (Option.isSome(yield* Ref.get(committed))) return;
    yield* owned;
    yield* checkStop(item, initial.jobId);

    if (control !== undefined) {
      yield* control.guard;
      yield* checkStop(item, initial.jobId);
    }
  });

  const save = (next: RenderState) =>
    Effect.andThen(owned, writeRender(next)).pipe(Effect.uninterruptible);

  const saveAgain = (
    next: RenderState,
    retries: number,
  ): Effect.Effect<void, Effect.Error<ReturnType<typeof save>>, Workspace> =>
    Effect.catch(save(next), (failure) =>
      retries === 0
        ? Effect.fail(failure)
        : Effect.andThen(
            Effect.logWarning(`Retrying the published render's final state: ${failure.message}`),
            saveAgain(next, retries - 1),
          ),
    );

  const finish = Effect.fn("render.finish")(function* (exit: Exit.Exit<Ended, CutfacError>) {
    const endedAt = yield* Clock.currentTimeMillis;
    const receipt = yield* Ref.get(committed);

    const ended: Ended = Option.getOrElse(receipt, () =>
      Exit.isSuccess(exit)
        ? exit.value
        : { status: Cause.hasInterrupts(exit.cause) ? "stopped" : "failed" },
    );

    const error = Exit.isFailure(exit)
      ? Cause.findErrorOption(exit.cause)
      : Option.none<CutfacError>();

    const now = yield* Ref.get(state);

    const final: RenderState = {
      ...now,
      ...ended,
      endedAt,
      preview: undefined,
      log: Option.isSome(error) ? appendLog(now.log, plainLine(error.value.message)) : now.log,
    };

    const clearStop = Effect.ignore(ws.remove(stopPath(item, initial.jobId)));

    const saved = yield* Effect.exit(Option.isNone(receipt) ? save(final) : saveAgain(final, 2));

    if (Exit.isSuccess(saved)) {
      yield* clearStop;
      yield* Ref.set(state, final);

      return final;
    }

    const unsaved = `The render ended ${final.status}, but its final state could not be saved.`;

    if (Option.isSome(receipt)) yield* Effect.logWarning(unsaved, saved.cause);

    // The output is published either way; only an unpublished render reads as failed.
    const kept: RenderState = Option.isSome(receipt)
      ? { ...final, log: appendLog(final.log, unsaved) }
      : {
          ...final,
          status: "failed",
          code: undefined,
          digest: undefined,
          log: appendLog(final.log, "Could not save the final render state."),
        };

    yield* Ref.set(state, kept);

    if (Option.isNone(receipt) && (yield* Effect.isSuccess(save(kept)))) yield* clearStop;
    else yield* Effect.ignore(Effect.andThen(held, discardRunning(initial)));

    return kept;
  });

  if (control !== undefined) yield* control.guard;
  yield* held;

  // Older renderers don't hold a lease and may have started during admission.
  if (!sameRender(previous, yield* readRender(item))) return yield* busy;

  return {
    initial,
    source,
    plan,
    absCwd,
    state,
    done,
    check,
    committed,
    commit,
    save,
    finish,
    control,
  };
});

export type Job = Effect.Success<ReturnType<typeof prepareJob>>;
