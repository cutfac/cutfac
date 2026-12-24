import { Result, Schema } from "effect";

import {
  Caption,
  FrameRange,
  placement,
  timeline,
  type Composition,
  type Scene,
  type Shot,
  type Visual,
} from "./composition.ts";
import { hasMotion } from "./compositionTransform.ts";

export const binding = { feedbackId: Schema.optionalKey(Schema.NonEmptyString) };

export const interval = { ...binding, range: FrameRange };

const subject = { ...interval, sceneId: Schema.NonEmptyString, layerId: Schema.NonEmptyString };

const delta = Schema.Int.check(Schema.isBetween({ minimum: -32768, maximum: 32768 }));

const side = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4096 }));

export const LayerCommand = Schema.Union([
  Schema.Struct({ ...subject, kind: Schema.Literal("move"), dx: delta, dy: delta }),
  Schema.Struct({ ...subject, kind: Schema.Literal("resize"), width: side, height: side }),
  Schema.Struct({ ...subject, kind: Schema.Literal("text"), text: Caption.fields.text }),
  Schema.Struct({ ...subject, kind: Schema.Literal("removeLayer") }),
  Schema.Struct({
    ...interval,
    kind: Schema.Literal("caption"),
    sceneId: Schema.optionalKey(Schema.NonEmptyString),
    caption: Caption,
  }),
]);

export type LayerCommand = typeof LayerCommand.Type;

export const freeLayerId = (layers: readonly Visual[]) => {
  const ids = new Set(layers.map((l) => l.id));
  let n = 1;

  while (ids.has(`caption-${n}`)) n++;

  return `caption-${n}`;
};

function modify(layer: Visual, command: LayerCommand): Visual[] {
  switch (command.kind) {
    case "move":
      return [
        {
          ...layer,
          x: layer.x + command.dx,
          y: layer.y + command.dy,
          ...(layer.toX !== undefined && { toX: layer.toX + command.dx }),
          ...(layer.toY !== undefined && { toY: layer.toY + command.dy }),
        },
      ];
    case "resize":
      return layer.kind === "text"
        ? []
        : [{ ...layer, width: command.width, height: command.height }];
    case "text":
      return layer.kind === "text" ? [{ ...layer, text: command.text }] : [];
    case "caption":
      return [command.caption];
    case "removeLayer":
      return [];
  }
}

function replaceLayer(
  scene: Scene,
  selected: Visual,
  command: LayerCommand,
  start: number,
  end: number,
) {
  const layers: Visual[] = [];

  for (const layer of scene.layers) {
    if (layer !== selected) {
      layers.push(layer);
      continue;
    }

    const span = placement(layer, scene.frames);
    const from = Math.max(start, span.from);
    const until = Math.min(end, span.until);
    const originId = layer.originId ?? layer.id;
    const sliced = span.from < from || until < span.until;

    const path =
      sliced && hasMotion(layer)
        ? { motion: layer.motion ?? { from: span.from, until: span.until } }
        : {};

    if (span.from < from)
      layers.push({ ...layer, ...path, originId, id: freeLayerId(scene.layers), until: from });

    for (const replacement of modify(layer, command)) {
      layers.push({ ...replacement, ...path, from, until });
    }

    if (until < span.until)
      layers.push({
        ...layer,
        ...path,
        originId,
        id: freeLayerId([...scene.layers, ...layers]),
        from: until,
      });
  }

  return { ...scene, layers };
}

export function layerRange(shots: readonly Shot[], shot: Shot, layer: Visual) {
  const span = placement(layer, shot.scene.frames);
  const range = { from: shot.from + span.from, until: shot.from + span.until };
  const origin = shot.scene.clip?.id;
  const middle = shots.findIndex((s) => s.scene.id === shot.scene.id);

  for (const dir of [-1, 1]) {
    for (let i = middle + dir; shots[i]; i += dir) {
      const adjacent = shots[i];

      if (adjacent === undefined) break;

      const candidate = adjacent.scene.layers.find(
        (l) => l.id === layer.id && l.kind === layer.kind,
      );

      if (candidate === undefined) break;
      const sliced = origin !== undefined && adjacent.scene.clip?.id === origin;

      const linked =
        layer.kind === "text" &&
        layer.linked === true &&
        candidate.kind === "text" &&
        candidate.linked === true &&
        candidate.text === layer.text;

      if (!sliced && !linked) break;
      const local = placement(candidate, adjacent.scene.frames);

      if (dir === -1 && adjacent.from + local.until === range.from)
        range.from = adjacent.from + local.from;
      else if (dir === 1 && adjacent.from + local.from === range.until)
        range.until = adjacent.from + local.until;
      else break;
    }
  }

  return range;
}

export function editLayers(film: Composition, command: LayerCommand) {
  const shots = timeline(film);
  const { sceneId, range } = command;
  const id = command.kind === "caption" ? command.caption.id : command.layerId;
  const subjectShot = shots.find((s) => s.scene.id === sceneId);
  const first = subjectShot?.scene.layers.find((layer) => layer.id === id);
  const insert = command.kind === "caption" && sceneId === undefined;

  if (!insert && first === undefined) return Result.fail("The layer is no longer available.");

  if (
    first !== undefined &&
    ((command.kind === "resize" && first.kind === "text") ||
      ((command.kind === "caption" || command.kind === "text") && first.kind !== "text"))
  )
    return Result.fail("This change does not match the layer type.");

  const scope =
    first !== undefined && subjectShot !== undefined
      ? layerRange(shots, subjectShot, first)
      : range;

  const crosses = shots.some((s) => range.from < s.until && s.until < range.until);
  let matched = false;

  const scenes = shots.map(({ scene, from, until }) => {
    if (from >= range.until || until <= range.from) return scene;
    const start = Math.max(0, range.from - from);
    const stop = Math.min(scene.frames, range.until - from);

    if (command.kind === "caption" && sceneId === undefined) {
      const caption = {
        ...command.caption,
        from: start,
        until: stop,
        ...(crosses && { linked: true }),
      };

      return { ...scene, layers: [...scene.layers, caption] };
    }

    const layer = scene.layers.find((l) => l.id === id);

    if (layer === undefined || from >= scope.until || until <= scope.from) return scene;
    const span = placement(layer, scene.frames);

    if (span.from >= stop || span.until <= start) return scene;

    matched = true;

    return replaceLayer(scene, layer, command, start, stop);
  });

  if (!insert && !matched) return Result.fail("Select frames where the layer is visible.");

  return Result.succeed({ ...film, scenes });
}
