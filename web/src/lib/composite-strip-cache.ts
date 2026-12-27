import { Option, Schema } from "effect";

import { PREVIEW_FRAMES } from "../../../src/core/videoPreviewSchema.ts";

export interface StripCacheStorage {
  readonly length?: number;
  key?(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function hashStripKey(input: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  let c = 0x85ebca6b;
  let d = 0xc2b2ae35;

  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca77);
    c = Math.imul(c ^ code, 0xc2b2ae3d);
    d = Math.imul(d ^ code, 0x27d4eb2f);
  }

  return [a, b, c, d].map((word) => (word >>> 0).toString(16).padStart(8, "0")).join("");
}

export function browserStripStorage(): StripCacheStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

const INDEX = "cutfac.cstrip.v1:index";

const STRIP_CACHE_VERSION = 1;

const MAX_TOTAL_CHARS = 1_500_000;

const MAX_ITEM_CHARS = 500_000;

const item = (key: string) => `cutfac.cstrip.v1:item:${encodeURIComponent(key)}`;

const indexOf = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));

const entryOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      owner: Schema.String,
      version: Schema.Literal(STRIP_CACHE_VERSION),
      entries: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
    }),
  ),
);

const LIMIT = 2 * PREVIEW_FRAMES;

function encodeItem(owner: string, entries: readonly (readonly [string, string])[]) {
  const kept: (readonly [string, string])[] = [];
  const payload = { owner, version: STRIP_CACHE_VERSION, entries: kept };
  let remaining = MAX_ITEM_CHARS - JSON.stringify(payload).length;

  for (const entry of entries.slice(-LIMIT).toReversed()) {
    remaining -= JSON.stringify(entry).length + (kept.length ? 1 : 0);

    if (remaining < 0) break;
    kept.unshift(entry);
  }

  return JSON.stringify(payload);
}

export function stripCache(storage: StripCacheStorage) {
  function readIndex() {
    const index = indexOf(storage.getItem(INDEX));

    if (Option.isSome(index)) return index.value;

    if (storage.length !== undefined && storage.key) {
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i);

        if (key?.startsWith("cutfac.cstrip.")) storage.removeItem(key);
      }
    }

    return [];
  }

  function evict(index: string[]) {
    const oldest = index.shift();

    if (oldest !== undefined) storage.removeItem(item(oldest));
  }

  return {
    load(key: string, owner: string) {
      try {
        const index = readIndex().filter((other) => other !== key);
        const value = storage.getItem(item(key));

        if (value === null) return [];
        const entry = Option.getOrUndefined(entryOf(value));

        if (!entry) {
          storage.removeItem(item(key));
          storage.setItem(INDEX, JSON.stringify(index));

          return [];
        }

        if (entry.owner !== owner) return [];
        index.push(key);

        while (index.length > 16) evict(index);
        storage.setItem(INDEX, JSON.stringify(index));

        return entry.entries.slice(-LIMIT);
      } catch {
        return [];
      }
    },
    save(key: string, owner: string, entries: readonly (readonly [string, string])[]) {
      try {
        const index = readIndex().filter((other) => other !== key);
        const value = encodeItem(owner, entries);

        if (value.length > MAX_ITEM_CHARS) return;

        while (index.length >= 16) evict(index);
        let total = index.reduce((sum, id) => sum + (storage.getItem(item(id))?.length ?? 0), 0);
        index.push(key);

        while (index.length) {
          const encodedIndex = JSON.stringify(index);
          const oldest = index[0];

          if (total + value.length + encodedIndex.length > MAX_TOTAL_CHARS) {
            if (oldest === undefined || oldest === key) return;
            total -= storage.getItem(item(oldest))?.length ?? 0;
            evict(index);
            continue;
          }

          try {
            storage.setItem(INDEX, encodedIndex);
            storage.setItem(item(key), value);

            return;
          } catch (error) {
            if (
              !(error instanceof Error && error.name === "QuotaExceededError") ||
              index.length === 1
            )
              return;
            evict(index);
          }
        }
      } catch {
        // Storage can be disabled during a session.
      }
    },
  };
}
