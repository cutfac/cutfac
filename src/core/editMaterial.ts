import {
  Cause,
  Context,
  type Crypto,
  Deferred,
  Effect,
  FiberSet,
  Layer,
  Option,
  Ref,
  Semaphore,
} from "effect";
import type { ChildProcessSpawner } from "effect/process";

import type { LiveComposition } from "./composition.ts";
import { masterForSelection } from "./compositionEdits.ts";
import { matchesRevision, openRevision } from "./compositionRevision.ts";
import { liveComposition } from "./compositionStore.ts";
import { buildContext } from "./editContext.ts";
import { editDir } from "./editFiles.ts";
import { type Item, getItem, listItemIds, mutateItem, updateFeedback } from "./items.ts";
import type { MediaKind } from "./media.ts";
import type { EditContext, Feedback } from "./schema.ts";
import { Workspace } from "./workspace.ts";

type MaterialServices = Workspace | Crypto.Crypto | ChildProcessSpawner.ChildProcessSpawner;

interface Target {
  readonly film: LiveComposition | undefined;
  readonly mediaName: string;
  readonly kind: MediaKind;
}

type Chosen =
  | { readonly ok: true; readonly target: Target }
  | { readonly ok: false; readonly warning: string };

interface MasterChoice {
  readonly master: string | undefined;
  readonly warnings: ReadonlyArray<string>;
}

const chooseTarget = Effect.fnUntraced(function* (
  item: Item,
  entry: Feedback,
  revision: string | undefined,
  live: LiveComposition | undefined,
): Effect.fn.Return<Chosen, never, Workspace | Crypto.Crypto> {
  if (revision !== undefined) {
    if (live !== undefined && live.revision === revision)
      return {
        ok: true,
        target: { film: live, mediaName: live.film.output, kind: "video" },
      };

    return yield* openRevision(item, revision).pipe(
      Effect.map((doc): Chosen => ({
        ok: true,
        target: {
          film: { ...doc, changes: [], published: false },
          mediaName: doc.film.output,
          kind: "video",
        },
      })),
      Effect.catch((error) => Effect.succeed<Chosen>({ ok: false, warning: error.message })),
    );
  }

  const media = item.media.find((m) => m.name === entry.media);

  if (media === undefined)
    return {
      ok: false,
      warning:
        entry.media === undefined
          ? "The request has no media to take a frame or clip from."
          : `${entry.media} is no longer on ${item.id}`,
    };

  return { ok: true, target: { film: undefined, mediaName: media.name, kind: media.kind } };
});

const chooseMaster = Effect.fnUntraced(function* (
  item: Item,
  film: LiveComposition,
  given: string | undefined,
): Effect.fn.Return<MasterChoice, never, Workspace | Crypto.Crypto> {
  if (given !== undefined) return { master: given, warnings: [] };

  if (!film.published) return { master: undefined, warnings: [] };

  return yield* Effect.gen(function* () {
    const latest = yield* liveComposition(item).pipe(
      Effect.orElseSucceed(() => Option.none<LiveComposition>()),
    );

    const reuse =
      Option.isSome(latest) &&
      latest.value.published &&
      (yield* matchesRevision(item, film, latest.value.revision));

    if (!reuse) return { master: undefined, warnings: [] };

    const master = yield* masterForSelection(item, film);

    return { master, warnings: [] };
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed<MasterChoice>({ master: undefined, warnings: [error.message] }),
    ),
  );
});

/**
 * Make the request's context files from the film as it was when the request was made. Failures
 * become warnings on the request and turn `preparing` off; this never fails.
 */
export const prepareMaterial = Effect.fn("edits.prepareMaterial")(function* (
  id: string,
  feedbackId: string,
  live?: LiveComposition,
): Effect.fn.Return<ReadonlyArray<string>, never, MaterialServices> {
  const ws = yield* Workspace;
  const found = yield* Effect.option(getItem(id));

  if (Option.isNone(found)) return [];
  const item = found.value;
  const entry = item.doc.feedback.find((f) => f.id === feedbackId);

  if (entry === undefined) {
    yield* ws.remove(editDir(item, feedbackId)).pipe(Effect.ignore);

    return [];
  }

  const fixed = entry.context;

  if (fixed?.preparing !== true) return [];

  const warnings = yield* Ref.make<ReadonlyArray<string>>([]);

  const warn = (more: ReadonlyArray<string>) =>
    more.length === 0 ? Effect.void : Ref.update(warnings, (all) => [...all, ...more]);

  const finish = (clip: string | undefined, frame: string | undefined) =>
    Effect.gen(function* () {
      const recorded = yield* Ref.get(warnings);

      return yield* mutateItem(id, (doc) =>
        updateFeedback(doc, id, feedbackId, (current) => ({
          ...current,
          context: {
            ...current.context,
            clip,
            frame,
            warnings: recorded.length === 0 ? undefined : recorded,
            preparing: undefined,
          },
        })),
      ).pipe(
        Effect.as(recorded),
        Effect.catchTag("NotFound", () =>
          ws
            .remove(editDir(item, feedbackId))
            .pipe(Effect.ignore, Effect.as<ReadonlyArray<string>>([])),
        ),
        Effect.catch((error) =>
          Effect.map(Ref.get(warnings), (all): ReadonlyArray<string> => [...all, error.message]),
        ),
      );
    });

  const build = Effect.gen(function* () {
    const chosen = yield* chooseTarget(item, entry, fixed.revision, live);

    if (!chosen.ok) {
      yield* warn([chosen.warning]);

      return yield* finish(undefined, undefined);
    }

    const { target } = chosen;

    const selected: MasterChoice =
      target.film === undefined
        ? { master: fixed.master, warnings: [] }
        : yield* chooseMaster(item, target.film, fixed.master);

    yield* warn(selected.warnings);

    const made = yield* buildContext(
      item,
      entry,
      target.mediaName,
      target.kind,
      target.film,
      selected.master,
    );

    yield* warn(made.warnings);
    const context: EditContext = made.context;

    return yield* finish(context.clip, context.frame);
  });

  return yield* build.pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        yield* warn([error.message]);

        return yield* finish(undefined, undefined);
      }),
    ),
  );
});

export interface EditMaterialService {
  /** Make the material in the background; joins the job already going for the request. */
  readonly prepare: (id: string, feedbackId: string, live?: LiveComposition) => Effect.Effect<void>;
  /** Wait for the material. Without a job, makes it now when the request still says `preparing`. */
  readonly ready: (id: string, feedbackId: string) => Effect.Effect<ReadonlyArray<string>>;
  /** Make the material again for every open request left `preparing` (after a restart). */
  readonly resume: Effect.Effect<void>;
}

type Job = Deferred.Deferred<ReadonlyArray<string>>;

interface Started {
  readonly done: Job;
  readonly fresh: boolean;
}

const jobKey = (id: string, feedbackId: string) => `${id}\0${feedbackId}`;

export const makeEditMaterial = Effect.gen(function* () {
  const context = yield* Effect.context<MaterialServices>();
  const fibers = yield* FiberSet.make<ReadonlyArray<string>, never>();
  const permits = yield* Semaphore.make(2);
  const jobs = yield* Ref.make<ReadonlyMap<string, Job>>(new Map());

  const jobFor = (id: string, feedbackId: string, live?: LiveComposition) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const key = jobKey(id, feedbackId);

        const started = yield* Ref.modify(
          jobs,
          (all): readonly [Started, ReadonlyMap<string, Job>] => {
            const existing = all.get(key);

            if (existing !== undefined) return [{ done: existing, fresh: false }, all];

            const done = Deferred.makeUnsafe<ReadonlyArray<string>>();
            const next = new Map(all);
            next.set(key, done);

            return [{ done, fresh: true }, next];
          },
        );

        if (!started.fresh) return started.done;
        const { done } = started;

        const work = permits
          .withPermits(1)(prepareMaterial(id, feedbackId, live))
          .pipe(
            Effect.provideContext(context),
            Effect.tap((warnings) => Deferred.succeed(done, warnings)),
            Effect.ensuring(
              Effect.gen(function* () {
                yield* Ref.update(jobs, (all) => {
                  if (all.get(key) !== done) return all;
                  const next = new Map(all);
                  next.delete(key);

                  return next;
                });
                yield* Deferred.succeed(done, []);
              }),
            ),
          );

        yield* FiberSet.run(fibers, work, { startImmediately: false });

        return done;
      }),
    );

  const prepare: EditMaterialService["prepare"] = (id, feedbackId, live) =>
    Effect.asVoid(jobFor(id, feedbackId, live));

  const ready: EditMaterialService["ready"] = (id, feedbackId) =>
    Effect.gen(function* () {
      const existing = yield* Ref.get(jobs).pipe(
        Effect.map((all) => all.get(jobKey(id, feedbackId))),
      );

      if (existing !== undefined) return yield* Deferred.await(existing);

      const preparing = yield* getItem(id).pipe(
        Effect.map(
          (item) => item.doc.feedback.find((f) => f.id === feedbackId)?.context?.preparing === true,
        ),
        Effect.orElseSucceed(() => false),
        Effect.provideContext(context),
      );

      if (!preparing) return [];

      return yield* Deferred.await(yield* jobFor(id, feedbackId));
    });

  const resume: EditMaterialService["resume"] = Effect.gen(function* () {
    const ids = yield* listItemIds().pipe(
      Effect.provideContext(context),
      Effect.orElseSucceed(() => []),
    );

    for (const id of ids) {
      const read = yield* getItem(id).pipe(
        Effect.provideContext(context),
        Effect.asSome,
        Effect.catchCause((cause) =>
          Effect.logWarning(
            `Could not read item ${id} to resume material`,
            Cause.pretty(cause),
          ).pipe(Effect.as(Option.none<Item>())),
        ),
      );

      if (Option.isNone(read)) continue;

      const item = read.value;

      for (const f of item.doc.feedback) {
        if (f.status === "open" && f.context?.preparing === true) yield* prepare(id, f.id);
      }
    }
  });

  return EditMaterial.of({ prepare, ready, resume });
});

export class EditMaterial extends Context.Service<EditMaterial, EditMaterialService>()(
  "cutfac/EditMaterial",
) {
  static readonly layer = Layer.effect(EditMaterial, makeEditMaterial);
}
