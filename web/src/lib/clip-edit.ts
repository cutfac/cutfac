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
import { itemStore, StaleWrite } from "./item-store.ts";
import { noteLocalRevision, trackLocalSave } from "./paint-timing.ts";
import type { Target } from "./target.ts";

export interface Footage {
  id: string;
  dir: string;
  name: string;
  stamp: string;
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

export async function openFootage({ id, dir, name }: Footage): Promise<LiveFilm> {
  const doc = await request(
    LiveComposition,
    "/api/item/composition/source" + q(id) + "&media=" + encodeURIComponent(name),
  );

  return { ...doc, id, dir };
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

async function save(
  base: LiveFilm,
  change: { film: Composition } | { command: ClipCommand },
  source?: string,
) {
  const items = itemStore(base.id);
  const owner = items.ticket();
  const store = filmStore(base.id);
  const ticket = store.ticket();
  const route = "command" in change ? "/command" : "";

  const response = await fetch(apiUrl("/api/item/composition" + route + q(base.id)), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ revision: base.revision, source, ...change }),
  });

  if (!response.ok) {
    const error = await failure(response);

    if (!items.current(owner)) return;

    if (error instanceof StaleRevisionError && error.part === "film") {
      items.reload();
      await store.refresh();

      if (!items.current(owner)) return;
      throw new StaleWrite();
    }

    if (response.status === 409) {
      items.reload();
      store.reload();
    }

    throw error;
  }

  const saved = await Schema.decodeUnknownPromise(LiveComposition)(await response.json());

  if (!items.current(owner)) return;

  noteLocalRevision(saved.revision);
  items.reload();
  const current = await store.accept(ticket, saved);

  if (!items.current(owner)) return;

  if (current?.revision !== saved.revision) throw new StaleWrite();

  return current;
}

export function startFilm(base: LiveFilm, source: string) {
  return trackLocalSave(save(base, { film: base.film }, source));
}

export function saveCommand(doc: LiveFilm, command: ClipCommand, source?: string) {
  return trackLocalSave(save(doc, { command }, source));
}
