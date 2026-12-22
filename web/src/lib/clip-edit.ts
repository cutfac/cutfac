import { Result, Schema } from "effect";

import {
  applyClipCommand,
  ReplacementInfo,
  type ClipCommand,
} from "../../../src/core/clipCommands.ts";
import {
  frameAt,
  frameUntil,
  LiveComposition,
  totalFrames,
  type Composition,
  type FrameRange,
} from "../../../src/core/composition.ts";
import { apiUrl, failure, q, request, StaleRevisionError } from "../api/client.ts";
import type { LiveFilm } from "./composition-preview.ts";
import { filmStore } from "./film-store.ts";
import { itemStore, type ItemStore, StaleWrite } from "./item-store.ts";
import { noteLocalRevision, trackLocalSave } from "./paint-timing.ts";
import type { Target } from "./target.ts";

export interface Footage {
  id: string;
  dir: string;
  name: string;
  stamp: string;
  /** The incarnation of the item the board showed the file under; see `LiveFilm.owner`. */
  owner?: string;
}

export function framesOf(film: Composition, target: Target): FrameRange | undefined {
  if (target.start === undefined || target.end === undefined) return;
  const from = frameAt(film.fps, target.start);
  const until = Math.min(totalFrames(film), frameUntil(film.fps, target.end));

  return until > from ? { from, until } : undefined;
}

export function replacementInfo(id: string, path: string) {
  return request(
    ReplacementInfo,
    "/api/item/composition/replacement" + q(id) + "&media=" + encodeURIComponent(path),
  );
}

export async function openFootage({ id, dir, name, owner }: Footage): Promise<LiveFilm> {
  const doc = await request(
    LiveComposition,
    "/api/item/composition/source" + q(id) + "&media=" + encodeURIComponent(name),
  );

  return { ...doc, id, dir, ...(owner !== undefined && { owner }) };
}

export function previewCommand(doc: LiveFilm, command: ClipCommand) {
  const change = applyClipCommand(doc.film, command);

  const assets =
    command.kind === "replace" && command.stamp && doc.assets[command.src] !== command.stamp
      ? { ...doc.assets, [command.src]: command.stamp }
      : doc.assets;

  return Result.map(change, (film) => ({ ...doc, assets, film, editing: true, published: false }));
}

export type PrepareFootage = () => Promise<{ media: string; revision: string }>;

/** The incarnation the film was read from; for one built by hand, the one the board shows. */
function ownerOf(base: LiveFilm, items: ItemStore) {
  if (base.owner !== undefined) return base.owner;

  if (items.data) return items.data.doc.created ?? "";

  try {
    return items.ifMatch([]).owner;
  } catch {
    return undefined;
  }
}

async function save(
  base: LiveFilm,
  change: { film: Composition } | { command: ClipCommand },
  source?: string,
) {
  const items = itemStore(base.id);
  const store = filmStore(base.id);
  const owner = ownerOf(base, items);

  // Unnamed, the save would take whichever video holds the id when it lands.
  if (owner === undefined) {
    items.reload();
    store.reload();

    return undefined;
  }

  const seen = items.ticket();
  const ticket = store.ticket();
  const route = "command" in change ? "/command" : "";

  const response = await fetch(apiUrl("/api/item/composition" + route + q(base.id)), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ revision: base.revision, source, ...change, ifMatch: { owner } }),
  });

  if (!response.ok) {
    const error = await failure(response);

    if (error instanceof StaleRevisionError && error.part === "owner") {
      items.reload();
      store.reload();

      return undefined;
    }

    if (error instanceof StaleRevisionError && error.part === "film") {
      if (!items.current(seen)) return;
      items.reload();
      await store.refresh();

      if (!items.current(seen)) return;
      throw new StaleWrite();
    }

    if (response.status === 409 && items.current(seen)) {
      items.reload();
      store.reload();
    }

    throw error;
  }

  const saved = await Schema.decodeUnknownPromise(LiveComposition)(await response.json());

  if (!items.current(seen)) return;

  noteLocalRevision(saved.revision);
  items.reload();
  const current = await store.accept(ticket, saved);

  if (!items.current(seen)) return;

  return current ?? saved;
}

export function startFilm(base: LiveFilm, source: string) {
  return trackLocalSave(save(base, { film: base.film }, source));
}

export function saveCommand(doc: LiveFilm, command: ClipCommand, source?: string) {
  return trackLocalSave(save(doc, { command }, source));
}
