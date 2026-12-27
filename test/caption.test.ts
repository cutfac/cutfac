// @effect-diagnostics strictEffectProvide:off
import { expect } from "bun:test";

import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, FileSystem } from "effect";

import { captionPixels, fontDigest } from "../src/core/caption.ts";
import { Workspace } from "../src/core/workspace.ts";
import { initWorkspace } from "../src/core/workspaceRoot.ts";
import { testEffect } from "./effect.ts";

const it = testEffect(BunServices.layer);

it.live("concurrent caption renders share a cached PNG and expose a font digest", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* initWorkspace(root, { name: "Captions" });
    yield* Effect.gen(function* () {
      const caption = {
        id: "title",
        kind: "text",
        x: 0,
        y: 0,
        text: "Hello",
        size: 32,
        color: "#ffffff",
      } as const;

      const [png, cached] = yield* Effect.all(
        [captionPixels(caption, 320), captionPixels({ ...caption }, 320)],
        { concurrency: "unbounded" },
      );

      expect(Array.from(png.subarray(0, 8))).toEqual([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      expect(cached).toBe(png);
      expect(yield* fontDigest).toMatch(/^[a-f0-9]{64}$/);
    }).pipe(Effect.provide(Workspace.layer(root)));
  }),
);
