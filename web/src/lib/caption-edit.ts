import { Schema } from "effect";

import {
  Caption,
  frameAt,
  frameUntil,
  layerBounds,
  placement,
  secondsAt,
  timeline,
  totalFrames,
  textHeight,
  type Composition,
  type FrameRange,
  type Shot,
  type Visual,
} from "../../../src/core/composition.ts";
import type { LiveFilm } from "./composition-preview.ts";
import type { Target } from "./target.ts";

export interface CaptionEdit {
  readonly base: LiveFilm;
  readonly source?: string;
  readonly range: FrameRange;
  readonly shot?: string;
  readonly scope?: FrameRange;
  readonly caption: Caption;
  readonly pending?: boolean;
  readonly awaitingRevision?: string;
}

export function matchesCaptionBase(edit: CaptionEdit, doc: LiveFilm) {
  return edit.awaitingRevision === undefined && edit.base.revision === doc.revision;
}

export function captionsAt(film: Composition, time: number) {
  const frame = Math.min(totalFrames(film) - 1, frameAt(film.fps, time));
  const shot = timeline(film).find((s) => s.until > frame);

  if (!shot) return [];
  const index = frame - shot.from;

  return shot.scene.layers.toReversed().flatMap((layer) => {
    if (layer.kind !== "text" || layer.opacity === 0) return [];
    const span = placement(layer, shot.scene.frames);

    if (index < span.from || index >= span.until) return [];

    return [{ caption: layer, shot, bounds: layerBounds(layer, span, index, film.width) }];
  });
}

const freeId = (layers: readonly Visual[]) => {
  const ids = new Set(layers.map((l) => l.id));
  let n = 1;

  while (ids.has(`caption-${n}`)) n++;

  return `caption-${n}`;
};

export function editCaption(
  base: LiveFilm,
  target: Target,
  shot: Shot,
  caption: Caption,
): CaptionEdit {
  const span = placement(caption, shot.scene.frames);
  const range = { from: shot.from + span.from, until: shot.from + span.until };

  if (caption.linked) {
    const shots = timeline(base.film);
    const middle = shots.findIndex((s) => s.scene.id === shot.scene.id);

    for (const dir of [-1, 1]) {
      for (let i = middle + dir; shots[i]; i += dir) {
        const adjacent = shots[i];
        const linked = adjacent?.scene.layers.find((l) => l.id === caption.id);

        if (!adjacent || linked?.kind !== "text" || !linked.linked || linked.text !== caption.text)
          break;
        const local = placement(linked, adjacent.scene.frames);

        if (dir === -1 && adjacent.from + local.until === range.from)
          range.from = adjacent.from + local.from;
        else if (dir === 1 && adjacent.from + local.from === range.until)
          range.until = adjacent.from + local.until;
        else break;
      }
    }
  }

  return retimeCaption({ base, shot: shot.scene.id, scope: range, range, caption }, target);
}

export function retimeCaption(edit: CaptionEdit, target: Target): CaptionEdit {
  if (
    target.start === undefined ||
    target.end === undefined ||
    edit.pending ||
    edit.awaitingRevision !== undefined
  )
    return edit;
  const { film } = edit.base;
  const { fps } = film;
  const from = Math.max(edit.scope?.from ?? 0, frameAt(fps, target.start));

  const until = Math.min(edit.scope?.until ?? totalFrames(film), frameUntil(fps, target.end));

  if (from >= until || (edit.range.from === from && edit.range.until === until)) return edit;

  return { ...edit, range: { from, until } };
}

export const validTitle = (edit: CaptionEdit) =>
  Schema.is(Caption)(edit.caption) && textHeight(edit.caption) * edit.base.film.width <= 9_000_000;

export function captionTarget(edit: CaptionEdit, target: Target) {
  const { fps } = edit.base.film;

  return {
    ...target,
    start: secondsAt(fps, edit.range.from),
    end: secondsAt(fps, edit.range.until),
  };
}

export function addCaption(
  base: LiveFilm,
  target: Target,
  time: number,
  text: string,
): CaptionEdit {
  const { film } = base;
  const { width, height, fps } = film;
  const frames = totalFrames(film);
  const from = Math.min(frames - 1, frameAt(fps, target.start ?? target.region?.at ?? time));
  const end = target.end ?? secondsAt(fps, from) + 3;
  const until = Math.min(frames, Math.max(from + 1, frameUntil(fps, end)));
  const box = target.region;

  const caption: Caption = {
    id: freeId(film.scenes.flatMap((s) => s.layers)),
    kind: "text",
    text,
    color: "#ffffff",
    size: Math.max(4, Math.round(width / 14)),
    x: Math.round(width * (box ? box.x + box.w / 2 : 0.5)),
    y: Math.round(height * (box ? box.y + box.h / 2 : 0.76)),
  };

  return { base, range: { from, until }, caption };
}

export function withCaption(edit: CaptionEdit): Composition {
  const { base, range, caption, shot } = edit;
  const { film } = base;
  const empty = !caption.text.trim();

  if (empty ? !shot : !validTitle(edit)) return film;
  const shots = timeline(film);
  const linked = !shot && shots.some((s) => range.from < s.until && s.until < range.until);

  return {
    ...film,
    scenes: shots.map(({ scene, from, until }) => {
      if (
        from >= range.until ||
        until <= range.from ||
        (shot !== undefined && scene.id !== shot && !caption.linked)
      )
        return scene;
      const start = Math.max(from, range.from) - from;
      const end = Math.min(until, range.until) - from;
      const next = { ...caption, from: start, until: end, ...(linked && { linked: true }) };

      if (!shot) return { ...scene, layers: [...scene.layers, next] };
      const layers: Visual[] = [];

      for (const layer of scene.layers) {
        if (layer.kind !== "text" || layer.id !== caption.id) {
          layers.push(layer);
          continue;
        }

        const span = placement(layer, scene.frames);

        const slicing = span.from < start || end < span.until;

        const path =
          slicing && (span.dx || span.dy)
            ? { motion: layer.motion ?? { from: span.from, until: span.until } }
            : {};

        if (span.from < start)
          layers.push({ ...layer, ...path, id: freeId(scene.layers), until: start });

        if (!empty) layers.push({ ...next, ...path });

        if (end < span.until)
          layers.push({ ...layer, ...path, id: freeId([...scene.layers, ...layers]), from: end });
      }

      return { ...scene, layers };
    }),
  };
}

export function moveCaption(edit: CaptionEdit, dx: number, dy: number): Caption {
  const {
    caption,
    base: { film },
  } = edit;

  const x = Math.round(Math.min(film.width, Math.max(0, caption.x + dx * film.width)));
  const y = Math.round(Math.min(film.height, Math.max(0, caption.y + dy * film.height)));

  return {
    ...caption,
    x,
    y,
    ...(caption.toX !== undefined && { toX: caption.toX + x - caption.x }),
    ...(caption.toY !== undefined && { toY: caption.toY + y - caption.y }),
  };
}
