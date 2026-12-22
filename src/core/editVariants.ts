import { Effect, Option, Ref } from "effect";

import type { LiveComposition } from "./composition.ts";
import { withFilmLockWaiting } from "./compositionEdits.ts";
import { rememberRevision } from "./compositionRevision.ts";
import { liveComposition, withFilmLock } from "./compositionStore.ts";
import { saveCodeTo } from "./editCode.ts";
import { isKeptFile, itemRel, variantCodeDir, variantsDir } from "./editFiles.ts";
import { Conflict, type CutfacError, InvalidRequest, StaleRevision } from "./errors.ts";
import { type IfMatch, ownerOf } from "./itemRevision.ts";
import {
  type Decision,
  type Item,
  findFeedback,
  getItem,
  mutateItem,
  shortId,
  updateFeedback,
  withDecision,
} from "./items.ts";
import { extension } from "./media.ts";
import { type Feedback } from "./schema.ts";
import { nowIso } from "./time.ts";
import { MAX_VARIANTS, type Variant, type Variants } from "./variantSchema.ts";
import { Workspace } from "./workspace.ts";

/** A request with versions saved, picked from or not. */
export type WithVersions = Feedback & {
  readonly variants: Variants & { readonly media: string };
};

/** Versions stay after one is kept, to switch to, until the item is done. */
export const hasVersions = (f: Feedback): f is WithVersions =>
  f.variants?.media !== undefined && f.variants.saved.length > 0;

/** A request with versions saved that the user has not picked from yet. */
export const pendingVariants = (f: Feedback): f is WithVersions =>
  f.decision === undefined && hasVersions(f);

/**
 * The agent left versions to pick from or a result to keep or roll back, and the user hasn't
 * decided yet. It waits for them even after the request was resolved.
 */
export const awaitsDecision = (f: Feedback) =>
  pendingVariants(f) || (f.decision === undefined && f.context?.after !== undefined);

/** The file a version is of when the agent does not name one. */
const variantMedia = (item: Item, f: Feedback) =>
  f.variants?.media ?? f.media ?? (item.media.length === 1 ? item.media[0]?.name : undefined);

/** The media a saved version is of, and the live film it captures when that is the film's output. */
export const variantSave = (
  item: Item,
  f: Feedback,
  mediaName: string | undefined,
  film: LiveComposition | undefined,
) => {
  const name =
    mediaName ?? f.variants?.media ?? f.media ?? film?.film.output ?? variantMedia(item, f);

  return { name, live: film?.film.output === name ? film : undefined };
};

/** The request's versions as `id "label"`, for a message that says which one is valid. */
export const versionChoices = (f: Feedback) => {
  const saved = f.variants?.saved ?? [];

  return saved.length === 0
    ? "There are no versions yet; versions come from save_variant."
    : `Valid versions: ${saved.map((v) => `${v.id} "${v.label}"`).join(", ")}.`;
};

/**
 * Save the media as it is now as one version of a request, for the user to compare with the
 * others and pick from. Saving again under the same label replaces that version with a new id.
 * The request must still await the user's decision when the take is recorded.
 */
export const saveVariant = Effect.fn("edits.saveVariant")(
  function* (
    id: string,
    feedbackId: string,
    label: string,
    mediaName?: string,
    expected?: string,
    before?: Effect.Effect<void, CutfacError, Workspace>,
  ) {
    if (before !== undefined) yield* before;
    const ws = yield* Workspace;
    const item = yield* getItem(id);
    const f = yield* findFeedback(item, feedbackId);
    const film = Option.getOrUndefined(yield* liveComposition(item));
    const { name, live } = variantSave(item, f, mediaName, film);
    const title = label.trim();
    const saved = f.variants?.saved ?? [];
    const replaced = saved.find((v) => v.label === title);

    yield* savable(f, feedbackId);

    if (title === "") return yield* new InvalidRequest({ message: "A version needs a label" });

    if (name === undefined) {
      return yield* new InvalidRequest({ message: "Name the media file this is a version of" });
    }

    yield* sameMedia(f, name);

    if (live === undefined && !item.media.some((m) => m.name === name)) {
      return yield* new InvalidRequest({ message: `No media named ${name} on ${id}` });
    }

    // While the user compares, the media goes back to how it was, so that has to be saved.
    if (f.media !== undefined && f.context?.before === undefined) {
      return yield* new InvalidRequest({
        message: `${feedbackId} has no saved before version to put back while the user compares`,
      });
    }

    if (replaced === undefined && saved.length >= MAX_VARIANTS) return yield* full();

    if (live !== undefined) {
      if (expected === undefined) {
        return yield* new InvalidRequest({
          message:
            "Send revision: the composition.revision your last compose returned for this take.",
        });
      }

      if (expected !== live.revision) {
        return yield* new StaleRevision({
          message:
            "The video changed after your compose. Call compose with the item id, make this take again on the latest revision, then save it.",
          part: "film",
          current: live.revision,
        });
      }
    }

    // A new take gets a new id, even under a label already used, so a pick of the take the user
    // saw never keeps another.
    let variantId = yield* shortId;

    while (saved.some((v) => v.id === variantId)) variantId = yield* shortId;
    const revision = live?.revision;

    const base =
      live === undefined ? undefined : (f.context?.beforeRevision ?? f.context?.revision);

    const draft = live === undefined ? undefined : yield* rememberRevision(item, live);

    const copy =
      live === undefined || live.published
        ? `${variantsDir(item, f.id)}/${variantId}.${extension(name)}`
        : undefined;

    const file = copy === undefined ? draft : itemRel(item, copy);

    if (file === undefined) return yield* new InvalidRequest({ message: "No version to save." });

    const variant: Variant = {
      id: variantId,
      label: title,
      file,
      revision,
      ...(base !== undefined && { base }),
      at: yield* nowIso,
    };

    const dropped = yield* Ref.make(Option.none<Variant>());
    const committed = yield* Ref.make(false);

    const next = yield* Effect.gen(function* () {
      if (copy !== undefined) yield* ws.copy(`${item.dir}/${name}`, copy);

      if (live === undefined) yield* saveCodeTo(item, variantCodeDir(item, f.id, variantId));

      return yield* mutateItem(
        id,
        (doc, current) =>
          Effect.gen(function* () {
            if (before !== undefined) yield* before;
            const entry = yield* findFeedback(current, feedbackId);
            yield* savable(entry, feedbackId);

            if (ownerOf(current) !== ownerOf(item) || entry.at !== f.at || !sameRun(f, entry))
              return yield* new Conflict({
                message:
                  "This request or its run changed while saving the take. Check the request again.",
              });
            yield* sameMedia(entry, name);
            const versions = entry.variants?.saved ?? [];
            const old = versions.find((v) => v.label === title);

            if (old === undefined && versions.length >= MAX_VARIANTS) return yield* full();
            yield* Ref.set(dropped, Option.fromUndefinedOr(old));

            return yield* updateFeedback(doc, id, feedbackId, (found) => ({
              ...found,
              variants: {
                ...found.variants,
                media: name,
                saved:
                  old === undefined
                    ? [...versions, variant]
                    : versions.map((v) => (v.id === old.id ? variant : v)),
              },
            }));
          }),
        (save) => Effect.andThen(save, Ref.set(committed, true)),
      );
    }).pipe(
      Effect.onError(() =>
        Effect.flatMap(Ref.get(committed), (stored) =>
          stored ? Effect.void : dropTake(item, f, variant),
        ),
      ),
      Effect.catchTag("StaleRevision", () =>
        Effect.fail(
          new Conflict({
            message: "The video changed while saving the take. Check the request again.",
          }),
        ),
      ),
    );

    const old = yield* Ref.get(dropped);

    if (Option.isSome(old)) yield* dropTake(next, f, old.value);

    const variants = (yield* findFeedback(next, feedbackId)).variants;

    return { item: next, variant, saved: variants?.saved.length ?? 0, wanted: variants?.wanted };
  },
  (effect, id) => withFilmLock({ id }, effect),
);

const sameRun = (before: Feedback, after: Feedback) =>
  before.run?.id === after.run?.id &&
  before.run?.host === after.run?.host &&
  before.run?.startedAt === after.run?.startedAt &&
  before.run?.owned === after.run?.owned &&
  before.run?.status === after.run?.status;

const savable = Effect.fnUntraced(function* (f: Feedback, feedbackId: string) {
  if (f.decision !== undefined)
    return yield* new InvalidRequest({ message: `The user already decided on ${feedbackId}` });

  if (f.status !== "open" || f.waiting !== undefined)
    return yield* new InvalidRequest({ message: `${feedbackId} is not open for new versions.` });
});

const sameMedia = (f: Feedback, name: string) => {
  const fixed = f.variants?.media ?? f.media;

  return fixed === undefined || name === fixed
    ? Effect.void
    : Effect.fail(new InvalidRequest({ message: `Versions of this request are of ${fixed}` }));
};

const full = () =>
  new InvalidRequest({
    message: `A request holds at most ${MAX_VARIANTS} versions; save under a label already used to replace one`,
  });

/** The files of a take a new one replaced under its label: its copy and its code. */
const dropTake = Effect.fnUntraced(function* (item: Item, f: Feedback, old: Variant) {
  const ws = yield* Workspace;
  const dir = variantsDir(item, f.id);
  const copy = `${item.dir}/${old.file}`;

  if (copy.startsWith(`${dir}/`)) yield* Effect.ignore(ws.remove(copy));
  yield* Effect.ignore(ws.remove(variantCodeDir(item, f.id, old.id)));
});

/** The user kept `picked`, whose copy is `after`; the other versions stay to switch to. */
export const markKept = Effect.fnUntraced(function* (
  item: Item,
  feedbackId: string,
  picked: string,
  after: string,
  afterRevision?: string,
  combined?: string,
  part?: { readonly start: number; readonly end: number },
) {
  const now = yield* nowIso;

  return yield* mutateItem(item.id, (doc) =>
    updateFeedback(doc, item.id, feedbackId, (entry) => {
      const { combined: _, part: _part, ...rest } = { saved: [], ...entry.variants };

      const variants: Variants =
        combined === undefined ? rest : { ...rest, combined, ...(part !== undefined && { part }) };

      return withDecision(
        {
          ...entry,
          context: { ...entry.context, after, afterRevision },
          variants: { ...variants, picked },
        },
        "approved",
        now,
      );
    }),
  );
});

const noCombined = (variants: Variants): Variants => {
  const { combined: _, part: _part, ...rest } = variants;

  return rest;
};

/**
 * The verdict on a request once undo or redo leaves its media holding `file`: back on a version the
 * user kept, that version is kept again.
 */
export const verdictOn = (
  f: Feedback,
  decision: Decision,
  file: string,
  now: string,
  label?: string,
  revision?: string,
  part?: { readonly start: number; readonly end: number },
) => {
  const version = f.variants?.saved.find((v) =>
    label !== undefined ? v.label === label : isKeptFile(file, f.id, v.id),
  );

  if (version === undefined || f.variants === undefined) {
    const cleared =
      decision !== "approved" && f.variants !== undefined
        ? { ...f, variants: noCombined(f.variants) }
        : f;

    return withDecision(cleared, decision, now);
  }

  const afterRevision = revision ?? version.revision;
  const combined = part === undefined ? undefined : afterRevision;

  const variants: Variants = {
    ...noCombined(f.variants),
    picked: version.label,
    ...(combined !== undefined && { combined }),
    ...(combined !== undefined && part !== undefined && { part }),
  };

  return withDecision(
    {
      ...f,
      ...(afterRevision !== undefined && {
        context: { ...f.context, after: file, afterRevision },
      }),
      variants,
    },
    "approved",
    now,
  );
};

/**
 * Delete the versions the user didn't keep once the item is done. Requests still waiting for a
 * pick keep theirs; the kept copies stay for undo. Which requests are settled, and whether the item
 * is done, is read under the item's lease; with `ifMatch`, the item must still be the one it names.
 * It all happens under the film lock, so a pick, restore, merge or saved take is never halfway
 * through when its versions go.
 */
export const pruneVersions = Effect.fn("edits.pruneVersions")(function* (
  id: string,
  ifMatch?: IfMatch,
) {
  const folders = yield* Ref.make<ReadonlyArray<string>>([]);

  const prune = mutateItem(
    id,
    (doc, item) => {
      if (doc.status !== "done") return Effect.succeed(doc);
      const settled = doc.feedback.filter((f) => f.decision !== undefined && hasVersions(f));

      if (settled.length === 0) return Effect.succeed(doc);
      const ids = new Set(settled.map((f) => f.id));

      const remove = [...ids].map((feedbackId) => variantsDir(item, feedbackId));

      return Effect.as(Ref.set(folders, remove), {
        ...doc,
        feedback: doc.feedback.map((f) =>
          ids.has(f.id) && f.variants !== undefined
            ? { ...f, variants: { ...f.variants, saved: [] } }
            : f,
        ),
      });
    },
    (save) =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        yield* save;

        for (const dir of yield* Ref.get(folders)) yield* ws.remove(dir);
      }),
    ifMatch,
  );

  return yield* withFilmLockWaiting({ id }, prune);
});
