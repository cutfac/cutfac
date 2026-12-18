import { clipSpan, sliceClip } from "./clipSlice.ts";
import type { Composition, FrameRange } from "./composition.ts";
import type { Scene } from "./compositionScene.ts";
import { currentEndOfResult, type ResolvedPiece } from "./variantMergeOrder.ts";
import { sameSceneContent, type Doc, type Piece, type Unit } from "./variantMergePieces.ts";
import type { MergeContext } from "./variantMergeRules.ts";

type JoinValue = "joined" | "cut" | "n/a";

function joinedPair(left: Piece | undefined, right: Piece | undefined): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.originScene === right.originScene &&
    left.sceneUntil === right.sceneFrom
  );
}

function joinValue(left: Piece | undefined, right: Piece | undefined): JoinValue {
  if (left === undefined || right === undefined) return "n/a";

  return joinedPair(left, right) ? "joined" : "cut";
}

function unitEndpoint(unit: Unit, doc: Doc, side: "left" | "right"): Piece | undefined {
  const pieces = unit.byDoc[doc];

  return side === "left" ? pieces.at(-1) : pieces[0];
}

function sidePiece(piece: ResolvedPiece, doc: Doc, side: "left" | "right"): Piece | undefined {
  if (doc === "current") return piece.currentSource ?? unitEndpoint(piece.target, doc, side);

  if (doc === "variant") return piece.variantSource ?? unitEndpoint(piece.target, doc, side);

  return unitEndpoint(piece.target, doc, side);
}

function docJoin(left: ResolvedPiece, right: ResolvedPiece, doc: Doc): JoinValue {
  return joinValue(sidePiece(left, doc, "left"), sidePiece(right, doc, "right"));
}

function internalJoin(left: ResolvedPiece, right: ResolvedPiece): boolean {
  if (left.target.kind === "coarse") {
    const doc = left.chosenDoc ?? "current";
    const leftSource = doc === "current" ? left.currentSource : left.variantSource;
    const rightSource = doc === "current" ? right.currentSource : right.variantSource;

    return joinedPair(leftSource, rightSource);
  }

  return joinedPair(left.currentSource, right.currentSource);
}

function decideJoin(left: ResolvedPiece, right: ResolvedPiece, ctx: MergeContext): boolean {
  if (left.target === right.target) return internalJoin(left, right);

  const base = docJoin(left, right, "base");
  const current = docJoin(left, right, "current");
  const variant = docJoin(left, right, "variant");

  if (variant === "n/a") {
    const chosen = current !== "n/a" ? current : base !== "n/a" ? base : "cut";

    return chosen === "joined";
  }

  if (current === "n/a" && base === "n/a") return variant === "joined";

  if (variant === base) return current === "joined";

  if (current === base) {
    const point = currentEndOfResult(left);

    if (ctx.range.from <= point && point <= ctx.range.until) {
      ctx.taken += 1;

      return variant === "joined";
    }

    ctx.outside += 1;

    return current === "joined";
  }

  return current === "joined";
}

const SPAN_EPS = 1e-7;

function sameClipSpan(left: Piece, right: Piece): boolean {
  return (
    left.clip.id === right.clip.id &&
    Math.abs(left.clip.from - right.clip.from) < SPAN_EPS &&
    Math.abs(left.clip.until - right.clip.until) < SPAN_EPS
  );
}

function findSameSpan(pieces: readonly Piece[], reference: Piece): Piece | undefined {
  let found: Piece | undefined;

  for (const piece of pieces) {
    if (!sameClipSpan(piece, reference)) continue;

    if (found !== undefined) return undefined;
    found = piece;
  }

  return found;
}

function sourceForDoc(piece: ResolvedPiece, doc: Doc): Piece | undefined {
  const primary = piece.currentSource ?? piece.variantSource;

  if (doc === "current") {
    if (piece.currentSource !== undefined) return piece.currentSource;

    return primary === undefined ? undefined : findSameSpan(piece.target.byDoc.current, primary);
  }

  if (doc === "variant") {
    if (piece.variantSource !== undefined) return piece.variantSource;

    return primary === undefined ? undefined : findSameSpan(piece.target.byDoc.variant, primary);
  }

  return primary === undefined ? undefined : findSameSpan(piece.target.byDoc.base, primary);
}

function startIdForDoc(piece: ResolvedPiece, doc: Doc): string | undefined {
  const source = sourceForDoc(piece, doc);

  return source !== undefined && source.sceneFrom === 0 ? source.originScene.id : undefined;
}

function currentStartPoint(piece: ResolvedPiece): number {
  const source = sourceForDoc(piece, "current");

  if (source !== undefined) return source.from;

  return piece.insertionP ?? 0;
}

interface StartIdChoice {
  readonly id: string | undefined;
  readonly origin: "current" | "variant";
}

function mergedStartId(piece: ResolvedPiece, range: FrameRange): StartIdChoice {
  const base = startIdForDoc(piece, "base");
  const current = startIdForDoc(piece, "current");
  const variant = startIdForDoc(piece, "variant");
  const variantPresent = sourceForDoc(piece, "variant") !== undefined;

  if (!variantPresent) return { id: current, origin: "current" };

  if (variant === base) return { id: current, origin: "current" };

  if (current === base) {
    const point = currentStartPoint(piece);

    if (range.from <= point && point <= range.until && variant !== undefined)
      return { id: variant, origin: "variant" };

    return { id: current, origin: "current" };
  }

  return { id: current, origin: "current" };
}

function variantIdSource(pieces: readonly ResolvedPiece[], content: Scene): Scene | undefined {
  let source: Scene | undefined;
  let until = 0;

  for (const piece of pieces) {
    const variant = piece.variantSource;

    if (variant === undefined) return undefined;

    if (source === undefined) {
      if (variant.sceneFrom !== 0) return undefined;
      source = variant.originScene;
      until = variant.sceneUntil;
    } else {
      if (variant.originScene !== source || variant.sceneFrom !== until) return undefined;
      until = variant.sceneUntil;
    }
  }

  if (source === undefined) return undefined;
  const slice = sliceClip(source, 0, until, source.id);

  return sameSceneContent(slice, content) ? source : undefined;
}

interface BundleBase {
  readonly pieces: readonly ResolvedPiece[];
  readonly content: Scene;
  readonly clipId: string;
  readonly variantScene: Scene | undefined;
}

type SliceBundle = BundleBase & {
  readonly kind: "current" | "variant";
  readonly source: Scene;
  readonly from: number;
  readonly until: number;
};

type SceneBundle = BundleBase & {
  readonly kind: "scene";
  readonly scene: Scene;
};

type Bundle = SliceBundle | SceneBundle;

function makeSliceBundle(
  kind: "current" | "variant",
  pieces: readonly ResolvedPiece[],
  source: Scene,
  from: number,
  until: number,
): SliceBundle {
  const content = sliceClip(source, from, until, source.id);

  return {
    kind,
    pieces,
    source,
    from,
    until,
    content,
    clipId: clipSpan(source).id,
    variantScene: variantIdSource(pieces, content),
  };
}

function makeSceneBundle(piece: ResolvedPiece): SceneBundle {
  const content = piece.scene;

  return {
    kind: "scene",
    pieces: [piece],
    scene: piece.scene,
    content,
    clipId: piece.clipId,
    variantScene: variantIdSource([piece], content),
  };
}

function bundleRun(run: readonly ResolvedPiece[]): Bundle[] {
  const bundles: Bundle[] = [];
  let index = 0;

  while (index < run.length) {
    const first = run[index];

    if (first === undefined) break;

    if (first.origin === "current" && first.currentSource !== undefined) {
      const source = first.currentSource.originScene;
      const from = first.currentSource.sceneFrom;
      let until = first.currentSource.sceneUntil;
      let end = index + 1;

      while (end < run.length) {
        const next = run[end];

        if (next === undefined) break;
        const current = next.currentSource;

        if (
          next.origin !== "current" ||
          current === undefined ||
          current.originScene !== source ||
          current.sceneFrom !== until
        )
          break;
        until = current.sceneUntil;
        end++;
      }

      bundles.push(makeSliceBundle("current", run.slice(index, end), source, from, until));
      index = end;
      continue;
    }

    if (first.origin === "variant" && first.variantSource !== undefined) {
      const source = first.variantSource.originScene;
      const from = first.variantSource.sceneFrom;
      let until = first.variantSource.sceneUntil;
      let end = index + 1;

      while (end < run.length) {
        const next = run[end];

        if (next === undefined) break;
        const variant = next.variantSource;

        if (
          next.origin !== "variant" ||
          variant === undefined ||
          variant.originScene !== source ||
          variant.sceneFrom !== until
        )
          break;
        until = variant.sceneUntil;
        end++;
      }

      bundles.push(makeSliceBundle("variant", run.slice(index, end), source, from, until));
      index = end;
      continue;
    }

    bundles.push(makeSceneBundle(first));
    index++;
  }

  return bundles;
}

function collectUsed(films: readonly Composition[]): Set<string> {
  const used = new Set<string>();

  for (const film of films) {
    for (const scene of film.scenes) {
      used.add(scene.id);

      if (scene.clip !== undefined) used.add(scene.clip.id);
    }
  }

  return used;
}

export function assembleScenes(
  pieces: readonly ResolvedPiece[],
  ctx: MergeContext,
  films: readonly Composition[],
): Scene[] {
  if (pieces.length === 0) return [];

  const bundles: Bundle[] = [];
  let run: ResolvedPiece[] = [];

  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index];

    if (piece === undefined) continue;
    const previous = index > 0 ? pieces[index - 1] : undefined;

    if (previous !== undefined && !decideJoin(previous, piece, ctx)) {
      bundles.push(...bundleRun(run));
      run = [piece];
    } else {
      run.push(piece);
    }
  }

  if (run.length > 0) bundles.push(...bundleRun(run));

  const used = collectUsed(films);
  const claimed = new Set<string>();
  const ids = new Map<Bundle, string>();
  const starts = new Map<Bundle, StartIdChoice>();

  for (const bundle of bundles) {
    const first = bundle.pieces[0];

    if (first !== undefined) starts.set(bundle, mergedStartId(first, ctx.range));
  }

  const claim = (bundle: Bundle, id: string): boolean => {
    if (claimed.has(id)) return false;
    claimed.add(id);
    used.add(id);
    ids.set(bundle, id);

    return true;
  };

  for (const bundle of bundles) {
    const start = starts.get(bundle);

    if (start?.origin !== "current" || start.id === undefined) continue;
    claim(bundle, start.id);
  }

  for (const bundle of bundles) {
    if (ids.has(bundle)) continue;
    const start = starts.get(bundle);

    if (start?.origin !== "variant" || start.id === undefined) continue;
    claim(bundle, start.id);
  }

  const fallbackId = (clipId: string): string => {
    const prefix = Array.from(clipId).slice(0, 70).join("");
    let index = 2;

    while (used.has(`${prefix}-${index}`)) index++;
    const id = `${prefix}-${index}`;
    used.add(id);
    claimed.add(id);

    return id;
  };

  for (const bundle of bundles) {
    if (ids.has(bundle)) continue;
    const candidate = bundle.variantScene;

    if (candidate !== undefined && !claimed.has(candidate.id)) {
      claim(bundle, candidate.id);
    } else {
      ids.set(bundle, fallbackId(bundle.clipId));
    }
  }

  const scenes: Scene[] = [];

  for (const bundle of bundles) {
    const id = ids.get(bundle);

    if (id === undefined) continue;

    if (bundle.kind === "scene") {
      scenes.push(id === bundle.scene.id ? bundle.scene : { ...bundle.scene, id });
    } else {
      scenes.push(sliceClip(bundle.source, bundle.from, bundle.until, id));
    }
  }

  return scenes;
}
