import { Schema } from "effect";

import { clipSpan, sliceClip } from "./clipSlice.ts";
import { timeline, type Composition, type FrameRange } from "./composition.ts";
import { Scene, Visual, footage, voice } from "./compositionScene.ts";
import type { ClipSpan } from "./compositionTime.ts";
import { sameEffects } from "./compositionTransform.ts";

export type Doc = "base" | "current" | "variant";

export const DOCS: readonly Doc[] = ["base", "current", "variant"];

const DOC_RANK: Readonly<Record<Doc, number>> = { base: 0, current: 1, variant: 2 };

const SPAN_EPS = 1e-7;

export interface Piece {
  readonly doc: Doc;
  readonly key: string;
  readonly scene: Scene;
  readonly originScene: Scene;
  readonly sceneId: string;
  readonly sceneFrom: number;
  readonly sceneUntil: number;
  readonly from: number;
  readonly until: number;
  readonly clip: ClipSpan;
  readonly order: number;
  readonly rounded: Scene;
}

export interface Unit {
  readonly id: number;
  readonly kind: "aligned" | "coarse" | "ambiguous";
  readonly key: string;
  readonly pieces: readonly Piece[];
  readonly byDoc: Readonly<Record<Doc, readonly Piece[]>>;
}

export interface Alignment {
  readonly units: readonly Unit[];
  readonly piecesByDoc: Readonly<Record<Doc, readonly Piece[]>>;
  readonly pieceUnit: ReadonlyMap<Piece, Unit>;
}

const round6 = (value: number): number => {
  const rounded = Number(value.toFixed(6));

  return rounded === 0 ? 0 : rounded;
};

function roundedTrack<T extends { phase?: number }>(track: T): T {
  if (track.phase === undefined) return track;

  return { ...track, phase: round6(track.phase) };
}

export function roundScene(scene: Scene): Scene {
  const { clip, video, audio, clipAudio, ...rest } = scene;

  return {
    ...rest,
    ...(clip !== undefined && {
      clip: { ...clip, from: round6(clip.from), until: round6(clip.until) },
    }),
    ...(video !== undefined && { video: roundedTrack(video) }),
    ...(audio !== undefined && { audio: roundedTrack(audio) }),
    ...(clipAudio !== undefined && { clipAudio: roundedTrack(clipAudio) }),
  };
}

const sameSceneValue = Schema.toEquivalence(Scene);

const sameVisualValue = Schema.toEquivalence(Visual);

const sameFootageValue = Schema.toEquivalence(Schema.UndefinedOr(footage));

const sameVoiceValue = Schema.toEquivalence(Schema.UndefinedOr(voice));

export const sameRoundedScene = sameSceneValue;

export function sameSceneContent(a: Scene, b: Scene): boolean {
  const left = roundScene(a);
  const right = roundScene(b);

  return sameSceneValue({ ...left, id: "" }, { ...right, id: "" });
}

export const sameLayer = sameVisualValue;

export function sameFootageGroup(a: Scene, b: Scene): boolean {
  return sameFootageValue(a.video, b.video) && sameFootageValue(a.clipAudio, b.clipAudio);
}

export function sameVoiceGroup(a: Scene, b: Scene): boolean {
  return sameVoiceValue(a.audio, b.audio);
}

export function sameLookGroup(a: Scene, b: Scene): boolean {
  return (
    a.background === b.background &&
    sameEffects(a, b) &&
    a.fadeIn === b.fadeIn &&
    a.fadeOut === b.fadeOut &&
    a.fadeInOffset === b.fadeInOffset &&
    a.fadeOutOffset === b.fadeOutOffset
  );
}

function orderedIds(scene: Scene, ids: ReadonlySet<string>): string[] {
  const result: string[] = [];

  for (const layer of scene.layers) if (ids.has(layer.id)) result.push(layer.id);

  return result;
}

export function sameOrderGroup(a: Scene, b: Scene, common: ReadonlySet<string>): boolean {
  const left = orderedIds(a, common);
  const right = orderedIds(b, common);

  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export function orderedLayerIds(scene: Scene, ids: ReadonlySet<string>): string[] {
  return orderedIds(scene, ids);
}

export function sameTiming(a: Piece, b: Piece): boolean {
  return (
    a.scene.frames === b.scene.frames &&
    a.clip.id === b.clip.id &&
    round6(a.clip.from) === round6(b.clip.from) &&
    round6(a.clip.until) === round6(b.clip.until)
  );
}

function collectCutPoints(films: readonly Composition[]): Map<string, Set<number>> {
  const points = new Map<string, Set<number>>();

  for (const film of films) {
    for (const scene of film.scenes) {
      const span = clipSpan(scene);
      let set = points.get(span.id);

      if (set === undefined) {
        set = new Set();
        points.set(span.id, set);
      }

      set.add(span.from);
      set.add(span.until);
    }
  }

  return points;
}

function buildDocPieces(
  doc: Doc,
  film: Composition,
  cutPoints: ReadonlyMap<string, ReadonlySet<number>>,
  startOrder: number,
) {
  const pieces: Piece[] = [];
  let order = startOrder;

  for (const shot of timeline(film)) {
    const scene = shot.scene;
    const span = clipSpan(scene);
    const points = cutPoints.get(span.id) ?? new Set<number>();
    const edges = new Set<number>([0, scene.frames]);

    for (const point of points) {
      const frame = ((point - span.from) * scene.frames) / (span.until - span.from);
      const rounded = Math.round(frame);

      if (frame > 0 && frame < scene.frames && Math.abs(frame - rounded) < SPAN_EPS)
        edges.add(rounded);
    }

    const cuts = [...edges].toSorted((a, b) => a - b);

    for (let index = 0; index + 1 < cuts.length; index++) {
      const from = cuts[index];
      const until = cuts[index + 1];

      if (from === undefined || until === undefined) continue;

      const pieceScene = sliceClip(scene, from, until, scene.id);
      const clip = clipSpan(scene, from, until);

      pieces.push({
        doc,
        key: `${clip.id}@${clip.from.toFixed(7)}`,
        scene: pieceScene,
        originScene: scene,
        sceneId: scene.id,
        sceneFrom: from,
        sceneUntil: until,
        from: shot.from + from,
        until: shot.from + until,
        clip,
        order: order++,
        rounded: roundScene(pieceScene),
      });
    }
  }

  return { pieces, nextOrder: order };
}

const sameSpan = (a: ClipSpan, b: ClipSpan): boolean =>
  Math.abs(a.from - b.from) < SPAN_EPS && Math.abs(a.until - b.until) < SPAN_EPS;

function comparePieces(a: Piece, b: Piece): number {
  const rank = DOC_RANK[a.doc] - DOC_RANK[b.doc];

  if (rank !== 0) return rank;
  const order = a.order - b.order;

  if (order !== 0) return order;

  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function componentGroups(pieces: readonly Piece[]): Piece[][] {
  const sorted = [...pieces].toSorted((a, b) => {
    const from = a.clip.from - b.clip.from;

    if (from !== 0) return from;
    const until = a.clip.until - b.clip.until;

    if (until !== 0) return until;

    return comparePieces(a, b);
  });

  const groups: Piece[][] = [];
  let current: Piece[] = [];
  let endMax = Number.NEGATIVE_INFINITY;

  for (const piece of sorted) {
    if (current.length === 0 || endMax - piece.clip.from <= SPAN_EPS) {
      if (current.length > 0) groups.push(current);
      current = [piece];
      endMax = piece.clip.until;
    } else {
      current.push(piece);

      if (piece.clip.until > endMax) endMax = piece.clip.until;
    }
  }

  if (current.length > 0) groups.push(current);

  return groups;
}

function classifyComponent(pieces: readonly Piece[]): "aligned" | "coarse" | "ambiguous" {
  for (const doc of DOCS) {
    const inDoc = pieces.filter((piece) => piece.doc === doc);
    inDoc.sort((a, b) => a.clip.from - b.clip.from || a.clip.until - b.clip.until);
    let maxUntil = Number.NEGATIVE_INFINITY;

    for (const piece of inDoc) {
      if (piece.clip.from < maxUntil - SPAN_EPS) return "ambiguous";

      if (piece.clip.until > maxUntil) maxUntil = piece.clip.until;
    }
  }

  const first = pieces[0];

  if (first === undefined) return "aligned";

  for (const piece of pieces) if (!sameSpan(piece.clip, first.clip)) return "coarse";

  return "aligned";
}

export function alignPieces(
  base: Composition,
  current: Composition,
  variant: Composition,
): Alignment {
  const cutPoints = collectCutPoints([base, current, variant]);
  const builtBase = buildDocPieces("base", base, cutPoints, 0);
  const builtCurrent = buildDocPieces("current", current, cutPoints, builtBase.nextOrder);
  const builtVariant = buildDocPieces("variant", variant, cutPoints, builtCurrent.nextOrder);

  const piecesByDoc: Record<Doc, readonly Piece[]> = {
    base: builtBase.pieces,
    current: builtCurrent.pieces,
    variant: builtVariant.pieces,
  };

  const byClip = new Map<string, Piece[]>();

  for (const piece of [...builtBase.pieces, ...builtCurrent.pieces, ...builtVariant.pieces]) {
    const list = byClip.get(piece.clip.id);

    if (list === undefined) byClip.set(piece.clip.id, [piece]);
    else list.push(piece);
  }

  const candidates: { pieces: Piece[]; kind: Unit["kind"] }[] = [];

  for (const pieces of byClip.values()) {
    for (const group of componentGroups(pieces)) {
      const sorted = group.toSorted(comparePieces);
      candidates.push({ pieces: sorted, kind: classifyComponent(sorted) });
    }
  }

  candidates.sort((a, b) => {
    const left = a.pieces[0];
    const right = b.pieces[0];

    if (left === undefined || right === undefined) return 0;

    return comparePieces(left, right);
  });

  const units: Unit[] = [];
  const pieceUnit = new Map<Piece, Unit>();

  candidates.forEach((candidate, index) => {
    const byDoc: Record<Doc, Piece[]> = { base: [], current: [], variant: [] };

    for (const piece of candidate.pieces) byDoc[piece.doc].push(piece);

    const first = candidate.pieces[0];

    const unit: Unit = {
      id: index,
      kind: candidate.kind,
      key: first?.key ?? "",
      pieces: candidate.pieces,
      byDoc,
    };

    units.push(unit);

    for (const piece of candidate.pieces) pieceUnit.set(piece, unit);
  });

  return { units, piecesByDoc, pieceUnit };
}

export function pieceRange(piece: Piece): FrameRange {
  return { from: piece.from, until: piece.until };
}

export function samePieces(a: readonly Piece[], b: readonly Piece[]): boolean {
  return (
    a.length === b.length &&
    a.every((piece, index) => {
      const other = b[index];

      return other !== undefined && sameSceneValue(piece.rounded, other.rounded);
    })
  );
}

export function boundRange(pieces: readonly Piece[]): FrameRange | undefined {
  if (pieces.length === 0) return undefined;
  let from = Number.POSITIVE_INFINITY;
  let until = Number.NEGATIVE_INFINITY;

  for (const piece of pieces) {
    if (piece.from < from) from = piece.from;

    if (piece.until > until) until = piece.until;
  }

  return { from, until };
}
