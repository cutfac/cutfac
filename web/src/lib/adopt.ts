import { Option, Schema } from "effect";

import type { AdoptionPreview } from "../../../src/core/adoptionSchema.ts";
import { secondsAt, timeline, type Composition } from "../../../src/core/composition.ts";
import { madeBy, type HistoryDoc } from "../../../src/core/historySchema.ts";
import type { PlanVersion } from "../../../src/core/planning.ts";
import type { Feedback } from "../../../src/core/schema.ts";
import { Shot, type Concept } from "../../../src/core/storyboard.ts";
import type { adoptEn } from "../i18n/adopt-en.ts";
import { productionLineage, type Production } from "./cut-lineage.ts";
import { formatTime } from "./time.ts";

export type AdoptMessages = typeof adoptEn;

export const ADOPTION_CONFLICT = "The video changed since you checked. Check the cuts again.";

export function ranges(numbers: readonly number[]): string {
  const sorted = [...new Set(numbers)].toSorted((a, b) => a - b);
  const labels: string[] = [];
  let start: number | undefined;
  let end = 0;

  for (const number of sorted) {
    if (start === undefined) {
      start = number;
      end = number;
      continue;
    }

    if (number === end + 1) {
      end = number;
      continue;
    }

    labels.push(start === end ? String(start) : `${start}–${end}`);
    start = number;
    end = number;
  }

  if (start !== undefined) labels.push(start === end ? String(start) : `${start}–${end}`);

  return labels.join(", ");
}

const secondsText = (seconds: number) => String(Number(seconds.toFixed(2)));

const clock = (seconds: number) => formatTime(seconds).replace(/\.0$/, "");

/**
 * The selected cuts of the active row that can be applied to the live film, in row order. Some
 * when the film has a scene for at least one selected cut; none when no live film exists, nothing
 * is selected, or no selected cut plays in the film.
 */
export function adoptableCuts(
  shots: readonly Pick<Shot, "id">[],
  selection: { readonly selected: readonly number[] } | undefined,
  film: Composition | undefined,
): Option.Option<readonly [string, ...string[]]> {
  if (selection === undefined || film === undefined) return Option.none();
  const ids: string[] = [];

  for (const number of selection.selected) {
    const id = shots[number - 1]?.id;

    if (id === undefined) return Option.none();

    if (!ids.includes(id)) ids.push(id);
  }

  const [first, ...rest] = ids;

  if (first === undefined) return Option.none();
  const scenes = new Set(film.scenes.map((scene) => scene.id));

  return ids.some((id) => scenes.has(id)) ? Option.some([first, ...rest]) : Option.none();
}

export function adoptSummary(preview: AdoptionPreview, t: AdoptMessages): string {
  const { cuts } = preview;

  if (cuts.length === 0) return "";
  const cutNumbers = ranges(cuts.map((cut) => cut.number));
  const sceneNumbers = ranges(cuts.map((cut) => cut.scene));
  const start = Math.min(...cuts.map((cut) => cut.start));
  const end = Math.max(...cuts.map((cut) => cut.end));

  return t.summary(cutNumbers, sceneNumbers, `${clock(start)}–${clock(end)}`, cuts.length > 1);
}

/** What applying the preview will change, in plain words, in the order to show it. */
export function adoptWarnings(preview: AdoptionPreview, t: AdoptMessages): string[] {
  const lines: string[] = [];
  const { shift } = preview;
  const amount = secondsText(Math.abs(shift));
  const moved = ranges(preview.moved);
  let timing: string | undefined;

  if (amount === "0") {
    if (moved !== "") timing = t.moved(moved, new Set(preview.moved).size > 1);
  } else {
    const firstScene = Math.min(...preview.cuts.map((cut) => cut.scene));
    const subject = firstScene === 1 ? t.opening : t.video;

    if (shift > 0)
      timing = moved === "" ? t.longer(subject, amount) : t.longerMoved(subject, amount, moved);
    else
      timing = moved === "" ? t.shorter(subject, amount) : t.shorterMoved(subject, amount, moved);
  }

  if (timing !== undefined) {
    lines.push(timing);

    if (preview.sound) lines.push(t.sound);
  }

  const scenesByShot = new Map(preview.cuts.map((cut) => [cut.shot, cut.scene]));

  const touched = [
    ...new Set(
      preview.touched.flatMap((shot) => {
        const scene = scenesByShot.get(shot);

        return scene === undefined ? [] : [scene];
      }),
    ),
  ];

  if (touched.length > 0) lines.push(t.touched(ranges(touched), touched.length > 1));

  const missing = preview.blocked
    .filter((block) => block.reason === "missing")
    .map((block) => block.number);

  if (missing.length > 0) lines.push(t.missing(ranges(missing), new Set(missing).size > 1));

  const pieces = preview.blocked
    .filter((block) => block.reason === "pieces")
    .map((block) => block.number);

  if (pieces.length > 0) lines.push(t.pieces(ranges(pieces), new Set(pieces).size > 1));

  return lines;
}

const sameShot = Schema.toEquivalence(Shot);

function withoutStill(shot: Shot): Shot {
  const { still: _, ...rest } = shot;

  return rest;
}

function baselineShots(lineage: readonly Production[]): ReadonlyMap<string, Shot> {
  const shots = new Map<string, Shot>();

  for (const { feedback, plan } of lineage.toReversed()) {
    const creative = feedback.creative;

    if (creative?.kind !== "produce") continue;
    const adopted = creative.adopt?.shots;

    if (adopted === undefined) {
      shots.clear();

      for (const shot of plan.shots) if (shot.id !== undefined) shots.set(shot.id, shot);

      continue;
    }

    const picked = new Set(adopted);

    for (const shot of plan.shots)
      if (shot.id !== undefined && picked.has(shot.id)) shots.set(shot.id, shot);
  }

  return shots;
}

function changedFrom(
  base: ReadonlyMap<string, Shot>,
  row: Concept,
  film: Composition,
): readonly string[] {
  const scenes = new Set(film.scenes.map((scene) => scene.id));
  const changed: string[] = [];

  for (const shot of row.shots) {
    if (shot.id === undefined || !scenes.has(shot.id)) continue;
    const original = base.get(shot.id);

    if (original !== undefined && !sameShot(withoutStill(shot), withoutStill(original)))
      changed.push(shot.id);
  }

  return changed;
}

/**
 * Shot ids in `row` whose shot differs from the same-id shot of a full `production` plan
 * (ignoring `still`) and that play as scenes of `film`, in row order.
 */
export function changedCuts(
  production: Concept,
  row: Concept,
  film: Composition,
): readonly string[] {
  const base = new Map(
    production.shots.flatMap((shot) => (shot.id === undefined ? [] : [[shot.id, shot] as const])),
  );

  return changedFrom(base, row, film);
}

export interface RowChangeInput {
  readonly lineage: readonly Production[];
  readonly version: Pick<PlanVersion, "id" | "origin"> | undefined;
  readonly row: Concept | undefined;
  readonly film: Composition | undefined;
}

/**
 * Which cuts of a row's plan differ from what the film was made from: the lineage folded oldest
 * to newest, where a full production replaces every shot and an adopt production overrides only
 * its adopted cuts.
 */
export function rowChangedCuts({ lineage, version, row, film }: RowChangeInput): readonly string[] {
  const creative = lineage[0]?.feedback.creative;

  if (creative?.kind !== "produce") return [];

  if (version === undefined || row === undefined || film === undefined) return [];

  if (creative.base === version.id || version.origin === "film") return [];

  return changedFrom(baselineShots(lineage), row, film);
}

export interface AdoptedSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * The span in seconds of the first contiguous run of `shots` as scenes of `film`, in film order.
 * None when any shot is not a scene of the film, or when no shot is given.
 */
export function adoptedSpan(
  film: Composition,
  shots: readonly string[],
): Option.Option<AdoptedSpan> {
  if (shots.length === 0) return Option.none();
  const wanted = new Set(shots);
  const entries = timeline(film);
  const picked = entries.filter((entry) => wanted.has(entry.scene.id));

  if (picked.length !== wanted.size) return Option.none();
  const startIndex = entries.findIndex((entry) => wanted.has(entry.scene.id));

  if (startIndex < 0) return Option.none();
  let endIndex = startIndex;

  while (endIndex + 1 < entries.length && wanted.has(entries[endIndex + 1]!.scene.id))
    endIndex += 1;
  const first = entries[startIndex]!;
  const last = entries[endIndex]!;

  return Option.some({
    start: secondsAt(film.fps, first.from),
    end: secondsAt(film.fps, last.until),
  });
}

const isAdoptRequest = (entry: Feedback) =>
  entry.creative?.kind === "produce" && entry.creative.adopt !== undefined;

const openUndecided = (entry: Feedback) => entry.status === "open" && entry.decision === undefined;

const inFlight = (entry: Feedback) =>
  openUndecided(entry) &&
  (entry.run?.status === "running" || (entry.run === undefined && entry.waiting !== undefined));

export type AdoptLanding =
  | { readonly kind: "drop" }
  | { readonly kind: "wait" }
  | { readonly kind: "land"; readonly span: AdoptedSpan };

function undoneAdopt(request: Feedback, history: HistoryDoc, media: string): boolean {
  if (request.decision === "restored") return true;

  if (request.decision === "approved") return false;
  const versions = history.versions;

  const at = versions.findLastIndex(
    (version) =>
      version.media === media && version.cause === "restore" && version.feedbackId === request.id,
  );

  if (at < 0) return false;

  return !versions.some((version, index) => {
    if (index <= at || version.media !== media) return false;
    const made = madeBy(versions, version);

    return made.cause !== "restore" && made.feedbackId === request.id;
  });
}

/**
 * What an armed apply request should do against the item's record and live film: wait while it is
 * running or queued for the board's agent; otherwise decide from the film lineage: land on its
 * cuts when the film is the one its production made, and drop it when it failed, was stopped,
 * superseded, undone, closed without its film, or its saved version left the film's lineage.
 * Wait only while an open request has no version in history yet or its film is still arriving.
 */
export function adoptLanding(
  request: Feedback,
  feedback: readonly Feedback[],
  history: HistoryDoc,
  film: Composition,
): AdoptLanding {
  if (!isAdoptRequest(request)) return { kind: "drop" };
  const status = request.run?.status;

  if (status === "failed" || status === "stopped") return { kind: "drop" };

  if (inFlight(request)) return { kind: "wait" };

  if (undoneAdopt(request, history, film.output)) return { kind: "drop" };
  const index = feedback.findIndex((entry) => entry.id === request.id);

  if (index < 0) return { kind: "drop" };
  const made = productionLineage(feedback, history, film)[0]?.feedback.id;
  const madeIndex = made === undefined ? -1 : feedback.findIndex((entry) => entry.id === made);

  if (madeIndex === index) {
    const span = Option.getOrUndefined(adoptedSpan(film, request.creative?.adopt?.shots ?? []));

    return span === undefined ? { kind: "wait" } : { kind: "land", span };
  }

  if (madeIndex > index) return { kind: "drop" };

  const madeVersion = history.versions.some(
    (version) => version.media === film.output && version.feedbackId === request.id,
  );

  if (madeVersion) return { kind: "drop" };

  if (!openUndecided(request)) return { kind: "drop" };

  return { kind: "wait" };
}

export interface ProductionTiming {
  readonly creative?:
    | {
        readonly kind?: string | undefined;
        readonly adopt?: unknown;
      }
    | undefined;
  readonly run?:
    | {
        readonly status?: string | undefined;
        readonly startedAt?: string | undefined;
        readonly finishedAt?: string | undefined;
      }
    | undefined;
}

/**
 * How many minutes a finished production run on this item usually took, rounded to a whole minute
 * and at least 1. Adopt runs are preferred when there are any. None when no run finished.
 */
export function adoptEstimate(entries: readonly ProductionTiming[]): Option.Option<number> {
  const runs: number[] = [];
  const adoptRuns: number[] = [];

  for (const entry of entries) {
    const { creative, run } = entry;

    if (creative?.kind !== "produce" || run?.status !== "done") continue;

    if (run.startedAt === undefined || run.finishedAt === undefined) continue;
    const started = Date.parse(run.startedAt);
    const finished = Date.parse(run.finishedAt);

    if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started) continue;
    const minutes = (finished - started) / 60_000;

    (creative.adopt === undefined ? runs : adoptRuns).push(minutes);
  }

  const sample = adoptRuns.length > 0 ? adoptRuns : runs;

  if (sample.length === 0) return Option.none();
  sample.sort((a, b) => a - b);
  const middle = Math.floor(sample.length / 2);

  const median =
    sample.length % 2 === 1 ? sample[middle]! : (sample[middle - 1]! + sample[middle]!) / 2;

  return Option.some(Math.max(1, Math.round(median)));
}

/** The request shown in chat for applying these cuts to the video. */
export function adoptBody(
  shots: readonly Pick<Shot, "id">[],
  ids: readonly string[],
  t: AdoptMessages,
): string {
  const numbers = ids.flatMap((id) => {
    const index = shots.findIndex((shot) => shot.id === id);

    return index < 0 ? [] : [index + 1];
  });

  return t.body(ranges(numbers));
}

export interface RunningAdopt {
  readonly feedback: string;
  readonly shots: readonly string[];
}

/** The newest apply request for `version` still in flight (running, or queued for the board's agent), from the request record. */
export function runningAdopt(
  feedback: readonly Feedback[],
  version: string,
): Option.Option<RunningAdopt> {
  const found = feedback.findLast((entry) => {
    const creative = entry.creative;

    return (
      creative?.kind === "produce" &&
      creative.adopt !== undefined &&
      creative.base === version &&
      inFlight(entry)
    );
  });

  if (found?.creative?.adopt === undefined) return Option.none();

  return Option.some({ feedback: found.id, shots: found.creative.adopt.shots });
}

export interface AdoptTracking {
  readonly seen: ReadonlySet<string>;
  readonly armed: ReadonlySet<string>;
}

/** The apply requests an editor opening the item watches: every one seen, the unfinished ones armed to land. */
export function initialAdoptTracking(feedback: readonly Feedback[]): AdoptTracking {
  const seen = new Set<string>();
  const armed = new Set<string>();

  for (const entry of feedback) {
    if (!isAdoptRequest(entry)) continue;
    seen.add(entry.id);

    const running = entry.run?.status === "running";

    if (openUndecided(entry) && (entry.run === undefined || running)) armed.add(entry.id);
  }

  return { seen, armed };
}

/** Arms apply requests the editor sees for the first time, even ones that finished before it noticed. */
export function nextAdoptTracking(
  previous: AdoptTracking,
  feedback: readonly Feedback[],
): AdoptTracking {
  const fresh = feedback.filter((entry) => isAdoptRequest(entry) && !previous.seen.has(entry.id));

  if (fresh.length === 0) return previous;
  const seen = new Set(previous.seen);
  const armed = new Set(previous.armed);

  for (const entry of fresh) {
    seen.add(entry.id);
    armed.add(entry.id);
  }

  return { seen, armed };
}
