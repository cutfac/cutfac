import { expect, test } from "bun:test";

import { Option, Result } from "effect";

import { applyClipCommand, type ClipCommand } from "../src/core/clipCommands.ts";
import { anchorSelection, resolveAnchor } from "../src/core/clipSelection.ts";
import {
  changedRanges,
  defineVideo,
  fadeAt,
  layerBounds,
  placement,
  sceneAt,
  sourceAt,
  timeline,
  totalFrames,
  type Composition,
} from "../src/core/composition.ts";

const original = defineVideo({
  version: 1,
  output: "out.mp4",
  width: 320,
  height: 180,
  fps: { num: 30, den: 1 },
  music: { src: "score.wav", offset: 3 },
  scenes: [
    {
      id: "first",
      frames: 300,
      video: { src: "one.mp4", offset: 10 },
      audio: { src: "voice.wav", offset: 5 },
      background: "#330011",
      fadeIn: 30,
      fadeOut: 30,
      layers: [
        {
          kind: "box",
          id: "square",
          width: 20,
          height: 20,
          color: "#112233",
          x: 20,
          y: 10,
          toX: 210,
          easing: "easeInOut",
        },
      ],
    },
    {
      id: "second",
      frames: 120,
      background: "#ff0000",
      video: { src: "two.mp4", offset: 8 },
      layers: [],
    },
  ],
});

const apply = (film: Composition, command: ClipCommand) =>
  Result.getOrThrow(applyClipCommand(film, command));

function at(film: Composition, frame: number) {
  const shot = Option.getOrThrow(sceneAt(timeline(film), frame));
  const local = frame - shot.from;
  const { scene } = shot;
  const layer = scene.layers[0];

  return {
    image: scene.video?.src,
    picture: sourceAt(scene.video, local),
    sound: sourceAt(scene.clipAudio ?? scene.video, local),
    voice: scene.audio && sourceAt(scene.audio, local),
    x: layer && layerBounds(layer, placement(layer, scene.frames), local, film.width).x,
    fade: fadeAt(scene, local),
  };
}

test("a split inside a fade or eased path changes no pictures or source timing", () => {
  const divided = apply(apply(original, { kind: "split", at: 9 }), { kind: "split", at: 282 });
  expect(divided.scenes.map((s) => s.frames)).toEqual([9, 273, 18, 120]);
  expect(changedRanges(original, divided)).toEqual([]);

  for (const frame of [0, 8, 9, 29, 179, 281, 282, 299, 300])
    expect(at(divided, frame)).toEqual(at(original, frame));
});

test("a replacement crosses a cut continuously and preserves both original audio tracks", () => {
  const range = { from: 270, until: 360 };
  const next = apply(original, { kind: "replace", range, src: "new.mp4", offset: 77 });
  expect(at(next, 269)).toEqual(at(original, 269));
  expect(at(next, 270)).toMatchObject({ image: "new.mp4", picture: 77, sound: 280, voice: 275 });
  expect(at(next, 300)).toMatchObject({ image: "new.mp4", picture: 107, sound: 8 });
  expect(at(next, 359).picture).toBe(166);
  expect(at(next, 360)).toEqual(at(original, 360));
  expect(next.music).toEqual(original.music);
  expect(changedRanges(original, next)).toEqual([
    { from: 270, until: 300 },
    { from: 300, until: 360 },
  ]);
});

test("cuts and speed edits retain an unbroken selection and invalidate one with missing footage", () => {
  const mark = Option.getOrThrow(
    anchorSelection(original, { start: 3, end: 7, region: { at: 11 } }),
  );

  const faster = apply(original, { kind: "speed", rate: 2, range: { from: 60, until: 240 } });
  const divided = apply(faster, { kind: "split", at: 90 });
  expect(totalFrames(divided)).toBe(330);
  expect(at(divided, 91)).toEqual(at(original, 122));
  expect(Option.getOrThrow(resolveAnchor(divided, mark))).toEqual({
    range: { from: 75, until: 135 },
    mark: 240,
  });
  const shorter = apply(divided, { kind: "delete", range: { from: 0, until: 15 } });
  expect(Option.getOrThrow(resolveAnchor(shorter, mark)).range).toEqual({ from: 60, until: 120 });
  const missing = apply(shorter, { kind: "delete", range: { from: 63, until: 65 } });
  expect(Option.isNone(resolveAnchor(missing, mark))).toBeTrue();
});

test("moving one layer over a subrange preserves its animation on both sides", () => {
  const range = { from: 80, until: 130 };

  const next = apply(original, {
    kind: "move",
    range,
    layerId: "square",
    sceneId: "first",
    dx: 20,
    dy: -2,
  });

  expect(changedRanges(original, next)).toEqual([range]);
  const opening = next.scenes[0]!;

  const x = (frame: number) => {
    const layer = opening.layers.find(
      (l) => (l.from ?? 0) <= frame && frame < (l.until ?? opening.frames),
    )!;

    return layerBounds(layer, placement(layer, opening.frames), frame, 320).x;
  };

  expect(x(79)).toEqual(at(original, 79).x!);
  expect(x(80)).toBe(at(original, 80).x! + 20);
  expect(x(130)).toEqual(at(original, 130).x!);
});

test("trimming preserves original in-points, and a new insert cannot silently broaden a pending request", () => {
  const anchor = Option.getOrThrow(anchorSelection(original, { start: 2, end: 6 }));
  const kept = apply(original, { kind: "trim", range: { from: 30, until: 200 } });
  expect(totalFrames(kept)).toBe(170);
  expect(at(kept, 0)).toEqual(at(original, 30));
  expect(kept.music?.offset).toBe(33);

  const next = apply(kept, {
    kind: "insert",
    at: 60,
    scene: { id: "ad", frames: 10, layers: [], background: "#121212" },
  });

  expect(Option.isNone(resolveAnchor(next, anchor))).toBeTrue();
  expect(at(next, 70)).toEqual(at(kept, 60));
});
