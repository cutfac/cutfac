import { Clock, Effect, Option, Ref } from "effect";

import { newUuid } from "./crypto.ts";
import { Conflict } from "./errors.ts";
import { fileKey } from "./fileName.ts";
import type { CheckedPointers } from "./itemPointers.ts";
import { copyPointerFrame } from "./pointerFrames.ts";
import type { ItemDoc, PointerObservation } from "./schema.ts";
import { Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

type Evidence = NonNullable<PointerObservation["evidence"]>;

export const POINTER_STAGING = `${STATE_DIR}/pointer-staging`;

const STALE_MS = 24 * 60 * 60 * 1000;

const isStagingName = (name: string) => /^[0-9a-f]{32}$/.test(name);

/** A part's files staged for a request: its excerpt, and its frame when one was copied. */
export interface StagedPart {
  readonly index: number;
  readonly key: string;
  readonly frame: boolean;
}

/**
 * A request being stored: the folder its parts' files wait in until it has an id, the id picked
 * while its video is locked, the request's own folder once claimed, and whether it was stored.
 */
export interface RequestFiles {
  readonly staging: Option.Option<string>;
  readonly feedbackId: Ref.Ref<Option.Option<string>>;
  readonly claimed: Ref.Ref<Option.Option<string>>;
  readonly committed: Ref.Ref<boolean>;
}

const evidenceFolder = (feedbackId: string, key: string) =>
  `edits/${feedbackId}/pointers/${fileKey(key)}`;

const expireStaging = Effect.fn("pointerEvidenceFiles.expire")(function* () {
  const ws = yield* Workspace;
  const cutoff = (yield* Clock.currentTimeMillis) - STALE_MS;

  for (const { name, dir, mtime } of yield* ws.list(POINTER_STAGING))
    if (dir && mtime < cutoff && isStagingName(name))
      yield* Effect.ignore(ws.remove(`${POINTER_STAGING}/${name}`));
});

/** A folder no other request has, for a request's parts' files until it is stored. */
const claimStaging = Effect.fnUntraced(function* () {
  const ws = yield* Workspace;
  const next = Effect.map(newUuid, (uuid) => `${POINTER_STAGING}/${uuid.replaceAll("-", "")}`);

  yield* ws.safeDirectory(POINTER_STAGING);
  yield* Effect.ignore(expireStaging());
  let folder = yield* next;

  while (!(yield* ws.claimFolder(folder))) folder = yield* next;

  return folder;
});

/**
 * Store a request with `store`. One with parts gets a staging folder first, which goes in every
 * outcome; the request's own folder goes too unless the request was stored.
 */
export const storingRequest = <A, E, R>(
  checked: CheckedPointers,
  store: (files: RequestFiles) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const staged = (checked.staged?.length ?? 0) > 0;

      const files: RequestFiles = {
        staging: staged ? Option.some(yield* claimStaging()) : Option.none(),
        feedbackId: yield* Ref.make(Option.none<string>()),
        claimed: yield* Ref.make(Option.none<string>()),
        committed: yield* Ref.make(false),
      };

      return files;
    }),
    store,
    (files) =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const stored = yield* Ref.get(files.committed);
        const claimed = stored ? Option.none() : yield* Ref.get(files.claimed);

        for (const folder of [...Option.toArray(files.staging), ...Option.toArray(claimed)])
          yield* Effect.ignore(ws.remove(folder));
      }),
  );

/**
 * Save each admitted part's excerpt, and its frame when the token still names a staged one, in
 * the request's staging folder, before its video is locked.
 */
export const stagePointerEvidence = Effect.fn("pointerEvidenceFiles.stage")(function* (
  files: RequestFiles,
  checked: CheckedPointers,
) {
  if (Option.isNone(files.staging)) return [];
  const ws = yield* Workspace;
  const staging = files.staging.value;

  return yield* Effect.forEach(checked.staged ?? [], ({ index, key, excerpt, frame }) =>
    Effect.gen(function* () {
      const dir = `${staging}/${fileKey(key)}`;

      yield* ws.safeDirectory(dir);
      yield* ws.writeText(`${dir}/excerpt.json`, excerpt);

      const framed =
        Option.isSome(frame) && (yield* copyPointerFrame(frame.value, `${dir}/frame.jpg`));

      const part: StagedPart = { index, key, frame: framed };

      return part;
    }),
  );
});

/** The observations naming the parts' files where the request keeps them, relative to its item. */
export const withEvidence = (
  checked: CheckedPointers,
  feedbackId: string,
  staged: ReadonlyArray<StagedPart>,
): CheckedPointers => {
  if (staged.length === 0) return checked;

  const saved = new Map(
    staged.map(({ index, key, frame }): [number, Evidence] => {
      const folder = evidenceFolder(feedbackId, key);
      const excerpt = `${folder}/excerpt.json`;

      return [index, frame ? { excerpt, frame: `${folder}/frame.jpg` } : { excerpt }];
    }),
  );

  const observations = (checked.pointerObservations ?? []).map((observation, index) => {
    const evidence = saved.get(index);

    return evidence === undefined ? observation : { ...observation, evidence };
  });

  return { ...checked, pointerObservations: observations };
};

/**
 * An id for a new request, picked while its video is locked: no request on it has the id and no
 * folder is named after it, so the folder claimed for it holds no other request's files.
 */
export const newRequestId = Effect.fn("pointerEvidenceFiles.newRequestId")(function* <R>(
  ownerDir: string,
  doc: ItemDoc,
  files: RequestFiles,
  newId: Effect.Effect<string, never, R>,
) {
  const ws = yield* Workspace;
  const taken = new Set(doc.feedback.map(({ id }) => id));
  let feedbackId = yield* newId;

  while (taken.has(feedbackId) || (yield* ws.exists(`${ownerDir}/edits/${feedbackId}`)))
    feedbackId = yield* newId;

  yield* Ref.set(files.feedbackId, Option.some(feedbackId));

  return feedbackId;
});

const moveIn = Effect.fnUntraced(function* (
  ownerDir: string,
  staging: string,
  feedbackId: string,
  files: RequestFiles,
  staged: ReadonlyArray<StagedPart>,
) {
  const ws = yield* Workspace;
  const folder = `${ownerDir}/edits/${feedbackId}`;

  if (!(yield* ws.claimFolder(folder)))
    return yield* new Conflict({
      message: "Something took this request's folder while it was being saved. Try again.",
    });

  yield* Ref.set(files.claimed, Option.some(folder));

  for (const { key, frame } of staged) {
    const from = `${staging}/${fileKey(key)}`;
    const to = `${ownerDir}/${evidenceFolder(feedbackId, key)}`;

    yield* ws.safeDirectory(to);
    yield* ws.publish(`${from}/excerpt.json`, `${to}/excerpt.json`);

    if (frame) yield* ws.publish(`${from}/frame.jpg`, `${to}/frame.jpg`);
  }
});

/**
 * The step that stores a request, which its video's lock runs uninterruptibly: one with parts
 * claims its own folder and moves its staged files in, then `save` writes the item if the lock is
 * still this process's; otherwise the request isn't stored and its folder goes again.
 */
export const committing =
  (ownerDir: string, files: RequestFiles, staged: ReadonlyArray<StagedPart>) =>
  <E>(save: Effect.Effect<void, E>) =>
    Effect.gen(function* () {
      const feedbackId = yield* Ref.get(files.feedbackId);

      if (Option.isSome(files.staging) && Option.isSome(feedbackId))
        yield* moveIn(ownerDir, files.staging.value, feedbackId.value, files, staged);

      yield* save;
      yield* Ref.set(files.committed, true);
    });
