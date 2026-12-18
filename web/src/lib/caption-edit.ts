import { Schema, Result } from "effect";

import { editLayers, freeLayerId, type LayerCommand } from "../../../src/core/clipLayers.ts";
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
    id: freeLayerId(film.scenes.flatMap((s) => s.layers)),
    kind: "text",
    text,
    color: "#ffffff",
    size: Math.max(4, Math.round(width / 14)),
    x: Math.round(width * (box ? box.x + box.w / 2 : 0.5)),
    y: Math.round(height * (box ? box.y + box.h / 2 : 0.76)),
  };

  return { base, range: { from, until }, caption };
}

export function captionCommand(edit: CaptionEdit): LayerCommand {
  const { range, caption, shot } = edit;

  if (!caption.text.trim() && shot)
    return { kind: "removeLayer", sceneId: shot, layerId: caption.id, range };

  return { kind: "caption", range, caption, ...(shot && { sceneId: shot }) };
}

export function withCaption(edit: CaptionEdit): Composition {
  const film = edit.base.film;

  if (!edit.caption.text.trim() ? !edit.shot : !validTitle(edit)) return film;
  const result = editLayers(film, captionCommand(edit));

  return Result.isSuccess(result) ? result.success : film;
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
