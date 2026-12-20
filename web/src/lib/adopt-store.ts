import type { AdoptionPreview, AdoptionPreviewRequest } from "../../../src/core/adoptionSchema.ts";
import type { Concept } from "../../../src/core/storyboard.ts";

export type AdoptSource = "prompt" | "row";

export interface AdoptState {
  readonly key: string;
  readonly source: AdoptSource;
  readonly base: string;
  readonly plan: Concept;
  readonly shots: readonly string[];
  readonly selected: readonly string[];
  readonly loading: boolean;
  readonly applying: boolean;
  readonly preview?: AdoptionPreview | undefined;
}

export interface AdoptRequest {
  readonly key: string;
  readonly source: AdoptSource;
  readonly base: string;
  readonly shots: readonly [string, ...string[]];
  readonly plan: Concept;
}

export interface AdoptEntry {
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => AdoptState | undefined;
}

export type AdoptPreviewLoader = (
  itemId: string,
  request: AdoptionPreviewRequest,
) => Promise<AdoptionPreview>;

const PREVIEW_DELAY = 250;

interface Entry extends AdoptEntry {
  state: AdoptState | undefined;
  sequence: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  pending: (() => void) | undefined;
  previewShots: readonly string[] | undefined;
  load: AdoptPreviewLoader | undefined;
  fail: ((cause: unknown) => void) | undefined;
  readonly listeners: Set<() => void>;
}

const entries = new Map<string, Entry>();

function entryOf(itemId: string): Entry {
  const existing = entries.get(itemId);

  if (existing !== undefined) return existing;
  const listeners = new Set<() => void>();

  const entry: Entry = {
    state: undefined,
    sequence: 0,
    timer: undefined,
    pending: undefined,
    previewShots: undefined,
    load: undefined,
    fail: undefined,
    listeners,
    subscribe: (listener) => {
      if (!entries.has(itemId)) entries.set(itemId, entry);
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => entry.state,
  };

  entries.set(itemId, entry);

  return entry;
}

export function adoptEntry(itemId: string): AdoptEntry {
  return entryOf(itemId);
}

function publish(entry: Entry, state: AdoptState | undefined) {
  entry.state = state;

  for (const listener of entry.listeners) listener();
}

function clearTimer(entry: Entry) {
  if (entry.timer !== undefined) {
    clearTimeout(entry.timer);
    entry.timer = undefined;
  }

  entry.pending = undefined;
}

function schedule(entry: Entry, run: () => void) {
  clearTimer(entry);
  entry.pending = run;
  entry.timer = setTimeout(() => {
    entry.timer = undefined;
    entry.pending = undefined;
    run();
  }, PREVIEW_DELAY);
}

/** Runs the pending preview check for `itemId` now, instead of when its timer fires. */
export function flushAdoptPreview(itemId: string): void {
  const entry = entries.get(itemId);
  const run = entry?.pending;

  if (entry === undefined || run === undefined) return;
  clearTimer(entry);
  run();
}

export function requestAdopt(
  itemId: string,
  request: AdoptRequest,
  load: AdoptPreviewLoader,
  fail?: (cause: unknown) => void,
) {
  const entry = entryOf(itemId);

  clearTimer(entry);
  entry.previewShots = undefined;
  entry.load = load;
  entry.fail = fail;
  const sequence = ++entry.sequence;
  const { key, source, base, shots, plan } = request;
  const offered = [...shots];

  publish(entry, {
    key,
    source,
    base,
    plan,
    shots: offered,
    selected: offered,
    loading: true,
    applying: false,
  });

  void load(itemId, { base, shots, plan })
    .then((preview) => {
      if (entry.sequence !== sequence || entry.state?.key !== key) return;
      const current = entry.state;

      if (current === undefined) return;
      entry.previewShots = offered;
      publish(entry, { ...current, loading: false, preview });
    })
    .catch((cause) => {
      if (entry.sequence !== sequence || entry.state?.key !== key) return;
      entry.previewShots = undefined;
      publish(entry, undefined);
      fail?.(cause);
    });
}

const sameShots = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((shot, index) => shot === b[index]);

export function selectAdoptShots(itemId: string, key: string, shots: readonly string[]): void {
  const entry = entries.get(itemId);
  const state = entry?.state;

  if (entry === undefined || state === undefined || state.key !== key || state.applying) return;
  const chosen = new Set(shots);
  const selected = state.shots.filter((shot) => chosen.has(shot));

  if (sameShots(selected, state.selected)) return;

  clearTimer(entry);
  const sequence = ++entry.sequence;

  const kept = entry.previewShots !== undefined && sameShots(selected, entry.previewShots);

  if (selected.length === 0 || kept) {
    publish(entry, { ...state, selected, loading: false });

    return;
  }

  publish(entry, { ...state, selected, loading: true });
  const [first, ...rest] = selected;

  if (first === undefined) return;
  const subset: [string, ...string[]] = [first, ...rest];

  schedule(entry, () => {
    if (entry.sequence !== sequence) return;
    const current = entry.state;
    const load = entry.load;

    if (current === undefined || current.key !== key || load === undefined) return;

    void load(itemId, { base: current.base, shots: subset, plan: current.plan })
      .then((preview) => {
        if (entry.sequence !== sequence || entry.state?.key !== key) return;
        const latest = entry.state;

        if (latest === undefined) return;
        entry.previewShots = selected;
        publish(entry, { ...latest, loading: false, preview });
      })
      .catch((cause) => {
        if (entry.sequence !== sequence || entry.state?.key !== key) return;
        entry.previewShots = undefined;
        publish(entry, undefined);
        entry.fail?.(cause);
      });
  });
}

export function closeAdopt(itemId: string) {
  const entry = entries.get(itemId);

  if (entry === undefined) return;
  clearTimer(entry);
  entry.sequence += 1;
  publish(entry, undefined);
}

export function clearAdopt(itemId: string) {
  const entry = entries.get(itemId);

  if (entry === undefined) return;
  clearTimer(entry);
  entry.sequence += 1;
  publish(entry, undefined);
  entries.delete(itemId);
}

export function setAdoptApplying(itemId: string, key: string, applying: boolean) {
  const entry = entries.get(itemId);
  const state = entry?.state;

  if (entry === undefined || state === undefined || state.key !== key) return;
  publish(entry, { ...state, applying });
}

export function trimPromptAdopt(itemId: string, key: string | undefined) {
  const entry = entries.get(itemId);
  const state = entry?.state;

  if (
    entry === undefined ||
    state === undefined ||
    state.source !== "prompt" ||
    state.key === key ||
    state.applying
  )
    return;
  clearTimer(entry);
  entry.sequence += 1;
  publish(entry, undefined);
}
