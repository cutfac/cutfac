import type { AdoptionPreview, AdoptionPreviewRequest } from "../../../src/core/adoptionSchema.ts";
import type { Concept } from "../../../src/core/storyboard.ts";

export type AdoptSource = "prompt" | "row";

export interface AdoptState {
  readonly key: string;
  readonly source: AdoptSource;
  readonly base: string;
  readonly plan: Concept;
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

interface Entry extends AdoptEntry {
  state: AdoptState | undefined;
  sequence: number;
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

export function requestAdopt(
  itemId: string,
  request: AdoptRequest,
  load: AdoptPreviewLoader,
  fail?: (cause: unknown) => void,
) {
  const entry = entryOf(itemId);
  const sequence = ++entry.sequence;
  const { key, source, base, shots, plan } = request;

  publish(entry, { key, source, base, plan, loading: true, applying: false });

  void load(itemId, { base, shots, plan })
    .then((preview) => {
      if (entry.sequence !== sequence || entry.state?.key !== key) return;
      publish(entry, { key, source, base, plan, loading: false, applying: false, preview });
    })
    .catch((cause) => {
      if (entry.sequence !== sequence || entry.state?.key !== key) return;
      publish(entry, undefined);
      fail?.(cause);
    });
}

export function closeAdopt(itemId: string) {
  const entry = entries.get(itemId);

  if (entry === undefined) return;
  entry.sequence += 1;
  publish(entry, undefined);
}

export function clearAdopt(itemId: string) {
  const entry = entries.get(itemId);

  if (entry === undefined) return;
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
  entry.sequence += 1;
  publish(entry, undefined);
}
