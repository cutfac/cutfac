import { Option } from "effect";

import { clipSpan } from "../../../src/core/clipSlice.ts";
import { timeline, type Composition } from "../../../src/core/composition.ts";
import {
  madeBy,
  type HistoryDoc,
  type HistoryEntry,
  type MediaVersion,
} from "../../../src/core/historySchema.ts";
import type { Feedback } from "../../../src/core/schema.ts";
import type { Concept } from "../../../src/core/storyboard.ts";

function headOf(history: HistoryDoc, media: string): MediaVersion | undefined {
  const id = history.heads[media]?.version;

  return id === undefined ? undefined : history.versions.find((version) => version.id === id);
}

export interface Production {
  readonly feedback: Feedback;
  readonly plan: Concept;
}

function madeByVersion(
  versions: ReadonlyArray<MediaVersion>,
  version: MediaVersion,
): MediaVersion | undefined {
  const made = madeBy(versions, version);

  return made.cause === "restore" ? undefined : made;
}

function revertedTo(
  versions: ReadonlyArray<MediaVersion>,
  media: string,
  version: MediaVersion,
): MediaVersion | undefined {
  const index = versions.findIndex((candidate) => candidate.id === version.id);
  const earlier = versions.slice(0, index < 0 ? 0 : index);

  const matching = (key: "revision" | "file") =>
    version[key] === undefined
      ? undefined
      : earlier.findLast(
          (candidate) => candidate.media === media && candidate[key] === version[key],
        );

  return matching("revision") ?? matching("file");
}

function neighborStart(
  versions: ReadonlyArray<MediaVersion>,
  media: string,
  version: MediaVersion,
  feedbackId: string,
): MediaVersion | undefined {
  const restoreIndex = versions.findIndex((candidate) => candidate.id === version.id);
  const before = versions.slice(0, restoreIndex < 0 ? 0 : restoreIndex);

  const first = before.findIndex(
    (candidate) =>
      candidate.media === media &&
      candidate.feedbackId === feedbackId &&
      candidate.cause !== "restore",
  );

  if (first < 0) return undefined;

  return before.slice(0, first).findLast((candidate) => candidate.media === media);
}

function lineageVersions(
  history: HistoryDoc,
  media: string,
  head: MediaVersion,
): readonly MediaVersion[] {
  const versions = history.versions;
  const applied = history.entries.slice(0, history.cursor);

  const versionOf = (id: string | undefined) =>
    versions.find((version) => version.id === id && version.media === media);

  const seen = new Set<string>();
  const walked: MediaVersion[] = [];

  let current: MediaVersion | undefined = head;

  while (current !== undefined && !seen.has(current.id)) {
    const { id, source }: MediaVersion = current;
    walked.push(current);
    seen.add(id);

    const entry = applied.findLast(
      (candidate): candidate is Extract<HistoryEntry, { kind: "media" }> =>
        candidate.kind === "media" && candidate.media === media && candidate.to === id,
    );

    const entryIndex = entry === undefined ? -1 : applied.lastIndexOf(entry);

    const startOfRestore = (version: MediaVersion): MediaVersion | undefined => {
      const feedbackId = version.feedbackId;

      if (feedbackId === undefined) return undefined;

      const earlier = entryIndex < 0 ? [] : applied.slice(0, entryIndex);

      const first = earlier.find(
        (candidate): candidate is Extract<HistoryEntry, { kind: "media" }> =>
          candidate.kind === "media" &&
          candidate.media === media &&
          candidate.cause === "edit" &&
          candidate.feedbackId === feedbackId,
      );

      if (first !== undefined) return versionOf(first.from);

      return neighborStart(versions, media, version, feedbackId);
    };

    const restored: MediaVersion | undefined =
      current.cause === "restore"
        ? (revertedTo(versions, media, current) ?? startOfRestore(current))
        : versionOf(entry?.from);

    const parent: MediaVersion | undefined = versionOf(source) ?? restored;

    current = parent;
  }

  return walked;
}

function lineageProduction(
  history: HistoryDoc,
  media: string,
  head: MediaVersion,
  candidates: ReadonlySet<string>,
): string | undefined {
  for (const version of lineageVersions(history, media, head)) {
    const made = madeByVersion(history.versions, version)?.feedbackId;

    if (made !== undefined && candidates.has(made)) return made;
  }

  return undefined;
}

/**
 * The production whose storyboard made this film. Among productions covering the most of the
 * film's cuts, prefers the head's production or the nearest candidate ancestor on its version
 * lineage (through edits, edit requests and restores, past a restore-before's feedback and never
 * undone versions), then the newest that made a version of this media, then the newest. When
 * none covers a cut, prefers the same lineage, then the newest that made a version of it, whose
 * cuts then show as missing on this earlier film.
 */
export function productionFor(
  feedback: readonly Feedback[],
  history: HistoryDoc,
  film: Composition,
): Option.Option<Production> {
  const versions = history.versions;
  const ids = new Set(timeline(film).map(({ scene }) => clipSpan(scene).id));

  const candidates = feedback.flatMap((entry) => {
    const creative = entry.creative;

    if (creative?.kind !== "produce" || creative.plan === undefined) return [];
    const plan = creative.plan;

    const shotIds = new Set(plan.shots.flatMap((shot) => (shot.id === undefined ? [] : [shot.id])));

    const covered = [...ids].filter((id) => shotIds.has(id)).length;

    return [{ feedback: entry, plan, covered }];
  });

  if (candidates.length === 0) return Option.none();

  const madeFilm = (id: string) => {
    const undoneAt = versions.findLastIndex(
      (version) =>
        version.media === film.output && version.cause === "restore" && version.feedbackId === id,
    );

    return versions.some(
      (version, index) =>
        index > undoneAt &&
        version.media === film.output &&
        madeByVersion(versions, version)?.feedbackId === id,
    );
  };

  const head = headOf(history, film.output);

  const behindHead = (group: typeof candidates) => {
    if (head === undefined) return undefined;
    const groupIds = new Set(group.map(({ feedback: entry }) => entry.id));
    const made = lineageProduction(history, film.output, head, groupIds);

    return group.find(({ feedback: entry }) => entry.id === made);
  };

  const top = Math.max(...candidates.map(({ covered }) => covered));

  if (top > 0) {
    const best = candidates.filter(({ covered }) => covered === top);
    const madeBest = best.findLast(({ feedback: entry }) => madeFilm(entry.id));

    return Option.some(behindHead(best) ?? madeBest ?? best.at(-1)!);
  }

  const lineal = behindHead(candidates);

  if (lineal !== undefined) return Option.some(lineal);

  const made = candidates.filter(({ feedback: entry }) => madeFilm(entry.id));

  return Option.fromUndefinedOr(made.at(-1));
}

function productionCandidates(feedback: readonly Feedback[]): ReadonlyMap<string, Production> {
  const found = new Map<string, Production>();

  for (const entry of feedback) {
    const creative = entry.creative;

    if (creative?.kind !== "produce" || creative.plan === undefined) continue;
    found.set(entry.id, { feedback: entry, plan: creative.plan });
  }

  return found;
}

/**
 * The productions whose versions lie on the film head's lineage, newest first: through edits,
 * edit requests and restores, past a restore-before's feedback and never undone versions. Unlike
 * `productionFor`, coverage doesn't choose between them. Falls back to `productionFor` when the
 * lineage holds no production.
 */
export function productionLineage(
  feedback: readonly Feedback[],
  history: HistoryDoc,
  film: Composition,
): readonly Production[] {
  const candidates = productionCandidates(feedback);
  const head = headOf(history, film.output);
  const chain: Production[] = [];
  const seen = new Set<string>();

  if (head !== undefined) {
    for (const version of lineageVersions(history, film.output, head)) {
      const made = madeByVersion(history.versions, version)?.feedbackId;

      if (made === undefined || seen.has(made)) continue;
      const production = candidates.get(made);

      if (production === undefined) continue;
      seen.add(made);
      chain.push(production);
    }
  }

  if (chain.length > 0) return chain;
  const fallback = Option.getOrUndefined(productionFor(feedback, history, film));

  return fallback === undefined ? [] : [fallback];
}

/** Whether `production` is the production whose plan made this film. */
export function madeByProduction(
  feedback: readonly Feedback[],
  history: HistoryDoc,
  film: Composition,
  production: string,
): boolean {
  return Option.match(productionFor(feedback, history, film), {
    onNone: () => false,
    onSome: (found) => found.feedback.id === production,
  });
}
