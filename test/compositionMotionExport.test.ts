import { expect } from "bun:test";

import { Effect } from "effect";

import {
  layerBounds,
  placement,
  type Composition,
  type Scene,
  type Visual,
} from "../src/core/composition.ts";
import { encodePart } from "../src/core/compositionEncode.ts";
import { sendcmdFilter } from "../src/core/compositionMotion.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { live } from "./compositionTimingSupport.ts";

live(
  "a moving layer stays at its clamped bounds inside and after its motion window",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;

      const layer: Visual = {
        kind: "box",
        id: "dot",
        color: "#ffffff",
        x: 20,
        y: 45,
        width: 10,
        height: 10,
        toX: 140,
        toY: 45,
        easing: "easeInOut",
        from: 0,
        until: 30,
        motion: { from: 5, until: 20 },
      };

      const scene: Scene = { id: "clip", frames: 30, background: "#000000", layers: [layer] };

      const film: Composition = {
        version: 1,
        output: "Master.mp4",
        width: 160,
        height: 90,
        fps: { num: 30, den: 1 },
        scenes: [scene],
      };

      yield* encodePart(
        film,
        { from: 0, until: 30, shot: { from: 0, until: 30, scene } },
        new Map(),
        "tmp",
        "motion.mp4",
      );
      const frames = [2, 12, 25];
      const file = yield* ws.abs("motion.raw");
      yield* runChecked("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-i",
        yield* ws.abs("motion.mp4"),
        "-vf",
        `select='${frames.map((n) => `eq(n,${n})`).join("+")}'`,
        "-fps_mode",
        "passthrough",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        file,
      ]);
      const pixels = yield* ws.peekBytes(file, 160 * 90 * 3 * frames.length);
      const span = placement(layer, scene.frames);

      for (const [slot, frame] of frames.entries()) {
        const bounds = layerBounds(layer, span, frame, film.width);
        let minX = 160;
        let maxX = -1;
        let minY = 90;
        let maxY = -1;

        for (let y = 0; y < 90; y++) {
          for (let x = 0; x < 160; x++) {
            const at = (slot * 160 * 90 + y * 160 + x) * 3;

            if ((pixels[at] ?? 0) > 128) {
              if (x < minX) minX = x;

              if (x > maxX) maxX = x;

              if (y < minY) minY = y;

              if (y > maxY) maxY = y;
            }
          }
        }

        expect({ minX, maxX, minY, maxY }).toEqual({
          minX: bounds.x,
          maxX: bounds.x + bounds.width - 1,
          minY: bounds.y,
          maxY: bounds.y + bounds.height - 1,
        });
      }
    }),
  15000,
);

live(
  "a long moving layer writes its commands to a file and matches the preview bounds",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const frames = 2800;

      const layer: Visual = {
        kind: "box",
        id: "dot",
        color: "#ffffff",
        x: 10,
        y: 45,
        width: 10,
        height: 10,
        toX: 16300,
        toY: 45,
        from: 0,
        until: frames,
      };

      const scene: Scene = { id: "clip", frames, background: "#000000", layers: [layer] };

      const film: Composition = {
        version: 1,
        output: "Master.mp4",
        width: 160,
        height: 90,
        fps: { num: 30, den: 1 },
        scenes: [scene],
      };

      yield* encodePart(
        film,
        { from: 0, until: frames, shot: { from: 0, until: frames, scene } },
        new Map(),
        "scratch-long",
        "long.mp4",
      );

      const commands = "scratch-long/motion.cmd";
      expect(yield* ws.exists(commands)).toBe(true);
      expect((yield* ws.readText(commands)).length).toBeGreaterThan(128 * 1024);
      expect(sendcmdFilter(yield* ws.abs(commands)).length).toBeLessThan(1024);

      const selected = [0, 5, 10];
      const file = yield* ws.abs("long.raw");
      yield* runChecked("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-i",
        yield* ws.abs("long.mp4"),
        "-vf",
        `select='${selected.map((n) => `eq(n,${n})`).join("+")}'`,
        "-fps_mode",
        "passthrough",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        file,
      ]);
      const pixels = yield* ws.peekBytes(file, 160 * 90 * 3 * selected.length);
      const span = placement(layer, scene.frames);

      for (const [slot, frame] of selected.entries()) {
        const bounds = layerBounds(layer, span, frame, film.width);
        let minX = 160;
        let maxX = -1;

        for (let y = 0; y < 90; y++) {
          for (let x = 0; x < 160; x++) {
            const at = (slot * 160 * 90 + y * 160 + x) * 3;

            if ((pixels[at] ?? 0) > 128) {
              if (x < minX) minX = x;

              if (x > maxX) maxX = x;
            }
          }
        }

        expect({ minX, maxX }).toEqual({
          minX: bounds.x,
          maxX: bounds.x + bounds.width - 1,
        });
      }
    }),
  30000,
);
