import { Result } from "effect";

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
import { q, request, send } from "../api/client.ts";
import type { LiveFilm } from "./composition-preview.ts";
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

function trackedSave(work: Promise<LiveComposition>): Promise<LiveComposition> {
  return trackLocalSave(
    work.then((saved) => {
      noteLocalRevision(saved.revision);

      return saved;
    }),
  );
}

export function startFilm(base: LiveFilm, source: string) {
  return trackedSave(
    send(LiveComposition, "POST", "/api/item/composition" + q(base.id), {
      revision: base.revision,
      source,
      film: base.film,
    }),
  );
}

export function saveCommand(doc: LiveFilm, command: ClipCommand, source?: string) {
  return trackedSave(
    send(LiveComposition, "POST", "/api/item/composition/command" + q(doc.id), {
      revision: doc.revision,
      source,
      command,
    }),
  );
}
