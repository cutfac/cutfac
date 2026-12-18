import { expect, test } from "bun:test";

import { Effect, Option, Schema } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { createItem } from "../src/core/items.ts";
import { readRender } from "../src/core/render.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const video: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const cut = (background: string, end = "#123456") =>
  defineVideo({
    version: 1,
    output: "Movie.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes: [
      { id: "intro", frames: 30, background, layers: [] },
      { id: "end", frames: 30, background: end, layers: [] },
    ],
  });

const fileOf = (response: Response) => decodedOf(Schema.Struct({ file: Schema.String }), response);

video(
  "download reuses a verified file, rejects a stale revision and keeps the first copy intact",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Delivery" });
      const { send, sendJson } = yield* boardServer();
      const read = Effect.map(liveComposition(item), Option.getOrThrow);

      const download = (revision: string) =>
        sendJson("POST", "/api/item/composition/download?id=delivery", { revision, focus: 0 });

      yield* saveFilm(item, cut("#112233"), undefined);
      const original = yield* read;

      const cards = yield* decodedOf(
        Schema.Array(Schema.Struct({ hasComposition: Schema.optionalKey(Schema.Boolean) })),
        yield* send("/api/items"),
      );

      expect(cards[0]?.hasComposition).toBeTrue();

      const paths = yield* Effect.all([download(original.revision), download(original.revision)], {
        concurrency: 2,
      });

      const a = yield* fileOf(paths[0]);
      const b = yield* fileOf(paths[1]);
      expect(b.file).toBe(a.file);
      const master = item.dir + "/Movie.mp4";
      const hash = yield* ws.digest(master);
      const firstJob = yield* readRender(item.id);
      expect((yield* fileOf(yield* download(original.revision))).file).toBe(a.file);
      expect(yield* readRender(item.id)).toEqual(firstJob);
      yield* saveFilm(item, cut("#445566"), original.revision);
      expect((yield* download(original.revision)).status).toBe(409);
      expect(yield* ws.digest(master)).toBe(hash);
      yield* saveFilm(item, cut("#445566", "#998877"), (yield* read).revision);
      const latest = yield* read;
      expect(latest.changes).toEqual([{ from: 30, until: 60 }]);
      expect(latest.sinceExport).toEqual([
        { from: 0, until: 30 },
        { from: 30, until: 60 },
      ]);
      const next = yield* fileOf(yield* download(latest.revision));
      expect((yield* read).sinceExport).toEqual([]);
      expect(yield* ws.digest(next.file)).toBe(yield* ws.digest(master));
      expect(yield* ws.digest(next.file)).not.toBe(hash);
      expect(yield* ws.digest(a.file)).toBe(hash);
    }),
  15000,
);
