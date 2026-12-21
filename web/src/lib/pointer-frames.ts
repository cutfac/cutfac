import { Option } from "effect";

import type { ItemPointer } from "../api.ts";

/** How long a send waits for a part's frame before it goes without one. */
export const FRAME_WAIT_MS = 4000;

/** Frames held at once; past it, the least recently used one that no send is taking goes. */
export const MAX_FRAMES = 24;

interface HeldFrame {
  readonly blob: Promise<Option.Option<Blob>>;
  url: Option.Option<string>;
  token: Promise<Option.Option<string>> | undefined;
  /** Sends under way that take this frame. */
  pins: number;
  /** Let go while a send was taking it; it goes once that send settles. */
  released: boolean;
}

/** In order of use, least recent first. */
const held = new Map<string, HeldFrame>();

const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

function touch(key: string, entry: HeldFrame) {
  held.delete(key);
  held.set(key, entry);
}

function drop(key: string, entry: HeldFrame) {
  held.delete(key);

  if (Option.isSome(entry.url)) {
    URL.revokeObjectURL(entry.url.value);
    changed();
  }
}

/** Let the least recently used frames no send is taking go, until at most `limit` are held. */
function trim(limit: number) {
  for (const [key, entry] of held) {
    if (held.size <= limit) return;

    if (entry.pins === 0) drop(key, entry);
  }
}

/** Keep the frame captured for the part `key` until it is released. */
export function holdFrame(key: string, frame: Promise<Option.Option<Blob>>): void {
  const previous = held.get(key);

  if (previous) drop(key, previous);

  trim(MAX_FRAMES - 1);

  const entry: HeldFrame = {
    blob: frame.catch(() => Option.none()),
    url: Option.none(),
    token: undefined,
    pins: 0,
    released: false,
  };

  held.set(key, entry);

  void entry.blob.then((blob) => {
    if (held.get(key) !== entry || Option.isNone(blob)) return;

    entry.url = Option.some(URL.createObjectURL(blob.value));
    changed();
  });
}

export function frameUrl(key: string): Option.Option<string> {
  return held.get(key)?.url ?? Option.none();
}

/** Calls `listener` whenever a frame's URL comes or goes. */
export function watchFrames(listener: () => void): () => void {
  listeners.add(listener);

  return () => void listeners.delete(listener);
}

// Loaded on the first upload, so what only holds or lets go of frames doesn't load the API client.
const uploadFrame = (frame: Blob) =>
  import("../api/pointer-frames.ts").then(({ uploadPointerFrame }) => uploadPointerFrame(frame));

function upload(entry: HeldFrame): Promise<Option.Option<string>> {
  const token: Promise<Option.Option<string>> = entry.blob
    .then((blob) =>
      Option.isNone(blob) ? Option.none<string>() : uploadFrame(blob.value).then(Option.some),
    )
    .catch(() => {
      // A failed upload is tried again by the next send.
      if (entry.token === token) entry.token = undefined;

      return Option.none();
    });

  entry.token = token;

  return token;
}

/** The staged frame of the part `key`, uploaded on first ask; none once `waitMs` passes first. */
export function frameToken(key: string, waitMs = FRAME_WAIT_MS): Promise<Option.Option<string>> {
  const entry = held.get(key);

  if (entry === undefined) return Promise.resolve(Option.none());

  touch(key, entry);
  const token = entry.token ?? upload(entry);

  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(Option.none()), waitMs);

    void token.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

/**
 * Keep the frames of the parts in `pointers` while a send takes them, even if they are released
 * or crowded out meanwhile. Returns what ends the hold.
 */
export function pinFrames(pointers: ReadonlyArray<ItemPointer>): () => void {
  const pinned = pointers.flatMap(({ part }) => {
    const entry = part && held.get(part.key);

    if (part === undefined || entry === undefined) return [];

    entry.pins += 1;
    touch(part.key, entry);

    return [[part.key, entry] as const];
  });

  let settled = false;

  return () => {
    if (settled) return;

    settled = true;

    for (const [key, entry] of pinned) {
      entry.pins -= 1;

      if (entry.pins === 0 && entry.released && held.get(key) === entry) drop(key, entry);
    }

    trim(MAX_FRAMES);
  };
}

export function releaseFrame(key: string): void {
  const entry = held.get(key);

  if (entry === undefined) return;

  if (entry.pins > 0) entry.released = true;
  else drop(key, entry);
}

/** Let go of the frames of the parts in `dropped`, except those of parts `kept` still takes. */
export function releaseParts(
  dropped: ReadonlyArray<ItemPointer>,
  kept: ReadonlyArray<ItemPointer> = [],
): void {
  const keep = new Set(kept.flatMap(({ part }) => (part ? [part.key] : [])));

  for (const { part } of dropped) if (part && !keep.has(part.key)) releaseFrame(part.key);
}
