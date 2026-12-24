import { changedRanges, type FrameRange } from "./composition.ts";
import type { Scene, Visual } from "./compositionScene.ts";
import {
  sameFootageGroup,
  sameLayer,
  sameLookGroup,
  sameOrderGroup,
  sameVoiceGroup,
  type Piece,
} from "./variantMergePieces.ts";
import {
  decide,
  judgeRanges,
  layerInfo,
  type ItemLayer,
  type Location,
  type MergeContext,
  type Resolution,
} from "./variantMergeRules.ts";
import type { MergePart } from "./variantMergeTypes.ts";

function withFootage(base: Scene, source: Scene): Scene {
  const { video: _video, clipAudio: _clipAudio, ...rest } = base;

  return {
    ...rest,
    ...(source.video !== undefined && { video: source.video }),
    ...(source.clipAudio !== undefined && { clipAudio: source.clipAudio }),
  };
}

function withVoice(base: Scene, source: Scene): Scene {
  const { audio: _audio, ...rest } = base;

  return { ...rest, ...(source.audio !== undefined && { audio: source.audio }) };
}

function withLook(base: Scene, source: Scene): Scene {
  const {
    background: _background,
    grade: _grade,
    blur: _blur,
    fadeIn: _fadeIn,
    fadeOut: _fadeOut,
    fadeInOffset: _fadeInOffset,
    fadeOutOffset: _fadeOutOffset,
    ...rest
  } = base;

  return {
    ...rest,
    background: source.background,
    ...(source.grade !== undefined && { grade: source.grade }),
    ...(source.blur !== undefined && { blur: source.blur }),
    ...(source.fadeIn !== undefined && { fadeIn: source.fadeIn }),
    ...(source.fadeOut !== undefined && { fadeOut: source.fadeOut }),
    ...(source.fadeInOffset !== undefined && { fadeInOffset: source.fadeInOffset }),
    ...(source.fadeOutOffset !== undefined && { fadeOutOffset: source.fadeOutOffset }),
  };
}

function withLayer(base: Scene, id: string, value: Visual | undefined): Scene {
  if (value === undefined)
    return { ...base, layers: base.layers.filter((layer) => layer.id !== id) };

  if (base.layers.some((layer) => layer.id === id))
    return {
      ...base,
      layers: base.layers.map((layer) => (layer.id === id ? value : layer)),
    };

  return { ...base, layers: [...base.layers, value] };
}

function withLayers(base: Scene, layers: readonly Visual[]): Scene {
  return { ...base, layers: [...layers] };
}

function insertByOrder(list: Visual[], order: readonly Visual[], layer: Visual): void {
  const position = order.findIndex((item) => item.id === layer.id);

  for (let index = position - 1; index >= 0; index--) {
    const previous = order[index];

    if (previous === undefined) continue;
    const at = list.findIndex((item) => item.id === previous.id);

    if (at !== -1) {
      list.splice(at + 1, 0, layer);

      return;
    }
  }

  list.unshift(layer);
}

function reorderLayers(
  layers: readonly Visual[],
  order: readonly Visual[],
  anchor: readonly Visual[],
): Visual[] {
  const byId = new Map<string, Visual>();

  for (const layer of layers) byId.set(layer.id, layer);

  const ordered: Visual[] = [];
  const placed = new Set<string>();

  for (const layer of order) {
    const value = byId.get(layer.id);

    if (value === undefined || placed.has(value.id)) continue;
    ordered.push(value);
    placed.add(value.id);
  }

  for (const layer of anchor) {
    if (placed.has(layer.id)) continue;
    const value = byId.get(layer.id);

    if (value === undefined) continue;
    insertByOrder(ordered, anchor, value);
    placed.add(value.id);
  }

  for (const layer of layers) {
    if (placed.has(layer.id)) continue;
    ordered.push(layer);
    placed.add(layer.id);
  }

  return ordered;
}

function withOrder(base: Scene, source: Scene): Scene {
  return withLayers(base, reorderLayers(base.layers, source.layers, base.layers));
}

function layerMap(scene: Scene): Map<string, Visual> {
  const map = new Map<string, Visual>();

  for (const layer of scene.layers) map.set(layer.id, layer);

  return map;
}

function sameLayerValue(a: Visual | undefined, b: Visual | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;

  return sameLayer(a, b);
}

function compareGroup(vEqualB: boolean, cEqualB: boolean, cEqualV: boolean) {
  if (vEqualB) return "keep";

  if (cEqualB) return "change";

  if (cEqualV) return "keep";

  return "conflict";
}

export function mergeDetail(
  basePiece: Piece,
  currentPiece: Piece,
  variantPiece: Piece,
  ctx: MergeContext,
): Resolution {
  const base = basePiece.scene;
  const current = currentPiece.scene;
  const variant = variantPiece.scene;
  const baseRounded = basePiece.rounded;
  const currentRounded = currentPiece.rounded;
  const variantRounded = variantPiece.rounded;
  const key = currentPiece.key;
  const sceneId = currentPiece.sceneId;
  const mine: FrameRange = { from: currentPiece.from, until: currentPiece.until };
  const theirs: FrameRange = { from: variantPiece.from, until: variantPiece.until };
  let scene: Scene = current;

  const touched = (modified: Scene): FrameRange[] => {
    const raw = changedRanges(ctx.single(base), ctx.single(modified));

    if (raw.length === 0) return [{ from: currentPiece.from, until: currentPiece.until }];

    return raw.map((range) => ({
      from: range.from + currentPiece.from,
      until: range.until + currentPiece.from,
    }));
  };

  const applyDecision = (
    kind: "change" | "conflict",
    part: MergePart,
    id: string,
    layer: ItemLayer | undefined,
    location: Location,
  ): boolean =>
    decide(ctx, {
      kind,
      id,
      part,
      scene: sceneId,
      layer,
      mine,
      theirs,
      location,
      insertionP: undefined,
    }) === "apply";

  const footageState = compareGroup(
    sameFootageGroup(variantRounded, baseRounded),
    sameFootageGroup(currentRounded, baseRounded),
    sameFootageGroup(currentRounded, variantRounded),
  );

  if (footageState !== "keep") {
    const location = judgeRanges(touched(withFootage(base, variant)), ctx.range);

    const applied = applyDecision(footageState, "footage", `footage:${key}`, undefined, location);

    if (applied) scene = withFootage(scene, variant);
  }

  const voiceState = compareGroup(
    sameVoiceGroup(variantRounded, baseRounded),
    sameVoiceGroup(currentRounded, baseRounded),
    sameVoiceGroup(currentRounded, variantRounded),
  );

  if (voiceState !== "keep") {
    const location = judgeRanges(touched(withVoice(base, variant)), ctx.range);
    const applied = applyDecision(voiceState, "voice", `voice:${key}`, undefined, location);

    if (applied) scene = withVoice(scene, variant);
  }

  const lookState = compareGroup(
    sameLookGroup(variantRounded, baseRounded),
    sameLookGroup(currentRounded, baseRounded),
    sameLookGroup(currentRounded, variantRounded),
  );

  if (lookState !== "keep") {
    const location = judgeRanges(touched(withLook(base, variant)), ctx.range);
    const applied = applyDecision(lookState, "look", `look:${key}`, undefined, location);

    if (applied) scene = withLook(scene, variant);
  }

  const baseLayers = layerMap(base);
  const currentLayers = layerMap(current);
  const variantLayers = layerMap(variant);
  const layerIds: string[] = [];
  const seenIds = new Set<string>();

  for (const layer of current.layers) {
    if (seenIds.has(layer.id)) continue;
    seenIds.add(layer.id);
    layerIds.push(layer.id);
  }

  for (const layer of base.layers) {
    if (seenIds.has(layer.id)) continue;
    seenIds.add(layer.id);
    layerIds.push(layer.id);
  }

  for (const layer of variant.layers) {
    if (seenIds.has(layer.id)) continue;
    seenIds.add(layer.id);
    layerIds.push(layer.id);
  }

  const finalLayers = new Map<string, Visual | undefined>();

  for (const id of layerIds) {
    const baseLayer = baseLayers.get(id);
    const currentLayer = currentLayers.get(id);
    const variantLayer = variantLayers.get(id);

    const state = compareGroup(
      sameLayerValue(variantLayer, baseLayer),
      sameLayerValue(currentLayer, baseLayer),
      sameLayerValue(currentLayer, variantLayer),
    );

    if (state === "keep") {
      finalLayers.set(id, currentLayer);
      continue;
    }

    const location = judgeRanges(touched(withLayer(base, id, variantLayer)), ctx.range);

    const applied = applyDecision(
      state,
      "layer",
      `layer:${key}:${id}`,
      layerInfo(id, currentLayer, variantLayer, baseLayer),
      location,
    );

    finalLayers.set(id, applied ? variantLayer : currentLayer);
  }

  const currentIds = new Set(current.layers.map((layer) => layer.id));
  let layers: Visual[] = [];

  for (const layer of current.layers) {
    const value = finalLayers.get(layer.id);

    if (value !== undefined) layers.push(value);
  }

  for (const layer of variant.layers) {
    if (currentIds.has(layer.id)) continue;
    const value = finalLayers.get(layer.id);

    if (value !== undefined) insertByOrder(layers, variant.layers, value);
  }

  const baseIds = new Set(base.layers.map((layer) => layer.id));
  const variantIds = new Set(variant.layers.map((layer) => layer.id));
  const common = new Set<string>();

  for (const layer of current.layers) {
    if (baseIds.has(layer.id) && variantIds.has(layer.id)) common.add(layer.id);
  }

  const orderState = compareGroup(
    sameOrderGroup(variantRounded, baseRounded, common),
    sameOrderGroup(currentRounded, baseRounded, common),
    sameOrderGroup(currentRounded, variantRounded, common),
  );

  if (orderState !== "keep") {
    const location = judgeRanges(touched(withOrder(base, variant)), ctx.range);
    const applied = applyDecision(orderState, "order", `order:${key}`, undefined, location);

    if (applied) layers = reorderLayers(layers, variant.layers, current.layers);
  }

  scene = withLayers(scene, layers);

  return { type: "detail", scene };
}
