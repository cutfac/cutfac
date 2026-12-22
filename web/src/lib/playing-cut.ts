import { Option, Schema } from "effect";
import { useContext, useEffect, useMemo, useRef, useState } from "react";

import type { Composition } from "../../../src/core/composition.ts";
import type { ItemDetail } from "../api.ts";
import { productionFor } from "./cut-lineage.ts";
import { cutMap, type CutMapSegment } from "./cut-map.ts";
import { EditorContext } from "./editor-context.ts";
import { useSessionField } from "./editor-session-hooks.ts";
import type { EditorSession } from "./editor-session.ts";
import type { Player } from "./player.ts";

export interface PlayingCut {
  readonly itemId: string;
  readonly shotId: string;
}

export const PlayingCutSchema = Schema.Struct({
  itemId: Schema.String,
  shotId: Schema.String,
});

const StoredPlayingCutSchema = Schema.Struct({
  itemId: Schema.String,
  shotId: Schema.String,
  publisher: Schema.optionalKey(Schema.String),
});

type StoredPlayingCut = typeof StoredPlayingCutSchema.Type;

export const PLAYING_CUT_STORAGE_KEY = "cutfac.playingCut";

export const PLAYING_CUT_LOW_ZOOM = 0.65;

export const PLAYING_CUT_RING =
  "border-sky-500 ring-4 ring-sky-500/50 shadow-md shadow-sky-500/25 dark:border-sky-400 dark:ring-sky-400/55 dark:shadow-sky-400/30";

export const PLAYING_CUT_LOW_ZOOM_RING =
  "border-sky-500 ring-8 ring-sky-500/60 shadow-lg shadow-sky-500/35 dark:border-sky-400 dark:ring-sky-400/65 dark:shadow-sky-400/40";

export const PLAYING_CUT_OUTLINE =
  "outline-4 outline-offset-2 outline-sky-500/75 dark:outline-sky-400/80";

export const PLAYING_CUT_LOW_ZOOM_OUTLINE =
  "outline-[6px] outline-offset-4 outline-sky-500/85 dark:outline-sky-400/90";

export const playingCutRing = (lowZoom = false) =>
  lowZoom ? PLAYING_CUT_LOW_ZOOM_RING : PLAYING_CUT_RING;

export const playingCutOutline = (lowZoom = false) =>
  lowZoom ? PLAYING_CUT_LOW_ZOOM_OUTLINE : PLAYING_CUT_OUTLINE;

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(StoredPlayingCutSchema));

const encodeStored = Schema.encodeSync(Schema.fromJsonString(StoredPlayingCutSchema));

function localStore(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

const storedListeners = new Set<() => void>();

const localPublishers = new Set<string>();

const verifiedRemotePublishers = new Set<string>();

function isRemoteStoredCut(entry: StoredPlayingCut): boolean {
  return (
    entry.publisher !== undefined &&
    verifiedRemotePublishers.has(entry.publisher) &&
    !localPublishers.has(entry.publisher)
  );
}

function notifyStoredPlayingCut(): void {
  for (const listener of storedListeners) listener();
}

function subscribeStoredPlayingCut(listener: () => void): () => void {
  storedListeners.add(listener);

  return () => {
    storedListeners.delete(listener);
  };
}

function readStoredEntry(storage?: Storage): Option.Option<StoredPlayingCut> {
  const target = storage ?? localStore();

  if (target === undefined) return Option.none();

  let raw: string | null;

  try {
    raw = target.getItem(PLAYING_CUT_STORAGE_KEY);
  } catch {
    return Option.none();
  }

  return Option.fromNullishOr(raw).pipe(Option.flatMap(decodeStored));
}

export function readStoredPlayingCut(storage?: Storage): Option.Option<PlayingCut> {
  return Option.map(readStoredEntry(storage), ({ itemId, shotId }) => ({ itemId, shotId }));
}

export function writeStoredPlayingCut(
  value: PlayingCut | undefined,
  expectedItemId?: string,
  publisher?: string,
): void {
  const target = localStore();

  if (target === undefined) return;

  let wrote = false;

  try {
    if (value !== undefined) {
      target.setItem(
        PLAYING_CUT_STORAGE_KEY,
        encodeStored(publisher === undefined ? value : { ...value, publisher }),
      );
      wrote = true;
    } else {
      const current = Option.getOrUndefined(readStoredEntry(target));

      if (publisher !== undefined) {
        if (current?.publisher !== publisher) return;

        if (expectedItemId !== undefined && current.itemId !== expectedItemId) return;
      } else if (
        expectedItemId !== undefined &&
        current !== undefined &&
        current.itemId !== expectedItemId
      ) {
        return;
      }

      target.removeItem(PLAYING_CUT_STORAGE_KEY);
      wrote = true;
    }
  } catch {}

  if (wrote) notifyStoredPlayingCut();
}

export function cutUnderTime(segments: readonly CutMapSegment[], time: number): string | undefined {
  for (const segment of segments) {
    if (segment.kind === "extra") continue;

    const shotId = segment.shot.id;

    if (shotId !== undefined && time >= segment.from && time < segment.until) return shotId;
  }

  return undefined;
}

export function playingCutForPlayer(
  itemId: string,
  segments: readonly CutMapSegment[],
  player: Pick<Player, "getState" | "scrubbing">,
): PlayingCut | undefined {
  const state = player.getState();

  if (state.paused && !player.scrubbing) return undefined;

  const shotId = cutUnderTime(segments, state.time);

  return shotId === undefined ? undefined : { itemId, shotId };
}

export function samePlayingCut(a: PlayingCut | undefined, b: PlayingCut | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;

  return a.itemId === b.itemId && a.shotId === b.shotId;
}

export function publishPlayingCut(
  session: EditorSession,
  next: PlayingCut | undefined,
  itemId?: string,
  publisher?: string,
): void {
  if (!samePlayingCut(session.get("playingCut"), next)) session.set("playingCut", next);

  writeStoredPlayingCut(next, itemId, publisher);
}

export function useSyncPlayingCut(
  itemId: string,
  item: ItemDetail | undefined,
  player: Player,
  film: Composition | undefined,
  session: EditorSession,
): void {
  const publisher = useRef<string | undefined>(undefined);

  const segments = useMemo(() => {
    const production =
      item && film ? productionFor(item.doc.feedback, item.history, film) : Option.none();

    return Option.isSome(production) && film ? cutMap(film, production.value.plan).segments : [];
  }, [item, film]);

  useEffect(() => {
    if (publisher.current === undefined) {
      publisher.current = crypto.randomUUID();
      localPublishers.add(publisher.current);
    }

    const owner = publisher.current;
    let current: PlayingCut | undefined;
    let primed = false;

    const update = () => {
      const next = playingCutForPlayer(itemId, segments, player);

      if (primed && samePlayingCut(current, next)) return;
      primed = true;
      current = next;
      publishPlayingCut(session, next, itemId, owner);
    };

    update();
    const unsubscribe = player.subscribe(update);

    return () => {
      unsubscribe();
      publishPlayingCut(session, undefined, itemId, owner);
    };
  }, [itemId, player, segments, session]);
}

function storageWindow(): Window | undefined {
  try {
    return typeof window === "undefined" ? undefined : window;
  } catch {
    return undefined;
  }
}

interface StoredCut {
  readonly value: PlayingCut | undefined;
  readonly remote: boolean;
}

const readStoredCut = (): StoredCut => {
  const entry = Option.getOrUndefined(readStoredEntry());

  return {
    value: entry === undefined ? undefined : { itemId: entry.itemId, shotId: entry.shotId },
    remote: entry !== undefined && isRemoteStoredCut(entry),
  };
};

export function usePlayingCut(itemId: string): string | undefined {
  const session = useContext(EditorContext);
  const [playing] = useSessionField("playingCut");
  const [stored, setStored] = useState<StoredCut>(() => readStoredCut());

  useEffect(() => {
    const sync = () =>
      setStored((previous) => {
        const next = readStoredCut();

        return previous.remote === next.remote && samePlayingCut(previous.value, next.value)
          ? previous
          : next;
      });

    sync();
    const unsubscribe = subscribeStoredPlayingCut(sync);
    const target = storageWindow();

    if (target === undefined) return unsubscribe;

    const onStorage = (event: StorageEvent) => {
      if (event.key !== PLAYING_CUT_STORAGE_KEY && event.key !== null) return;

      const payload = Option.fromNullishOr(event.newValue).pipe(Option.flatMap(decodeStored));
      const publisher = Option.getOrUndefined(payload)?.publisher;

      if (publisher !== undefined && !localPublishers.has(publisher))
        verifiedRemotePublishers.add(publisher);

      sync();
    };

    target.addEventListener("storage", onStorage);

    return () => {
      unsubscribe();
      target.removeEventListener("storage", onStorage);
    };
  }, []);

  // Absent session is unavailable; a present session's none is an authoritative cleared cut.
  const sessionCut: Option.Option<PlayingCut> | undefined =
    session === undefined ? undefined : Option.fromNullishOr(playing);

  const active =
    sessionCut === undefined
      ? stored.value
      : Option.match(sessionCut, {
          onNone: () => (stored.remote ? stored.value : undefined),
          onSome: (cut) => cut,
        });

  return active?.itemId === itemId ? active.shotId : undefined;
}
