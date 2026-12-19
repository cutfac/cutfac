import { expect, test } from "bun:test";

import { Deferred, Effect, Fiber, Option, Schema } from "effect";

import { secondsAt, type Composition } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { CACHE } from "../src/core/compositionScheduler.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { deriveFilmRow } from "../src/core/filmRow.ts";
import type { FilmRowRequest } from "../src/core/filmRowSchema.ts";
import { sceneStills } from "../src/core/filmRowStills.ts";
import { createItem } from "../src/core/items.ts";
import { probe } from "../src/core/media.ts";
import { Planning } from "../src/core/planning.ts";
import { MAIN_ROW, rowsOf } from "../src/core/planningCanvas.ts";
import { readPlanning } from "../src/core/planningStore.ts";
import { runChecked } from "../src/core/process.ts";
import { sceneDigest } from "../src/core/sceneDigest.ts";
import type { Concept, FilmStill, StoryboardEdit } from "../src/core/storyboard.ts";
import type { FrameProposal, StyleFrame } from "../src/core/styleFrame.ts";
import { colorBoard } from "../src/core/styleFrameStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { filmRowRoutes } from "../src/server/filmRow.ts";
import { eventually, testEffect } from "./effect.ts";
import { filmFor, filmRowRequest, plainProduction } from "./filmRowFixtures.ts";
import { decodedOf, workspaceRoutes } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("film row"));

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const sampleRgb = Effect.fnUntraced(function* (stillAbs: string, rawRel: string) {
  const ws = yield* Workspace;
  const rawAbs = yield* ws.abs(rawRel);

  yield* ws.safeDirectory(rawRel.slice(0, rawRel.lastIndexOf("/")));
  yield* runChecked("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-i",
    stillAbs,
    "-vf",
    "format=rgb24,scale=1:1:flags=area",
    "-frames:v",
    "1",
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    rawAbs,
  ]);

  const bytes = yield* ws.peekBytes(rawAbs, 3);

  yield* ws.remove(rawRel);

  return [bytes[0]!, bytes[1]!, bytes[2]!] as const;
});

live(
  "makes one cut per scene with its scene id, seconds and pinned still in one planning write",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const board = yield* plainProduction();
      const item = board.item;
      const film = filmFor(board.plan);

      yield* saveFilm(item, film, undefined);
      const doc = Option.getOrThrow(yield* liveComposition(item));

      const request = filmRowRequest({
        production: board.production.id,
        revision: doc.revision,
        plan: board.plan,
      });

      const before = yield* readPlanning(item);
      const saved = yield* deriveFilmRow(item.id, request);
      const version = saved.versions.at(-1)!;

      expect(saved.versions).toHaveLength(before.versions.length + 1);
      expect(saved.current).toBe(before.current);
      expect(version).toMatchObject({
        feedbackId: board.production.id,
        index: 0,
        manual: true,
        origin: "film",
        parent: board.base,
      });

      if (version.value.kind !== "board") throw new Error("Missing board");
      const plan = version.value.plan;
      const shots = plan.shots;

      expect(plan.title).toBe(request.title);
      expect(plan.why).toBe(request.why);
      expect(shots.map((shot) => shot.id)).toEqual(film.scenes.map((scene) => scene.id));
      expect(shots.map((shot) => shot.seconds)).toEqual([1, 0.5]);
      expect(shots.map((shot) => [shot.sketch, shot.visual, shot.line, shot.purpose])).toEqual([
        ["🌊", "Pier", "Go", "Opening"],
        ["🌊", "Boat", "Stay", "Opening"],
      ]);
      expect(shots[0]!.drawing).toBeUndefined();
      expect(shots[1]!.drawing).toBe("M 0 0 L 10 10");

      for (const [index, shot] of shots.entries()) {
        const scene = film.scenes[index]!;
        const still = shot.still!;

        expect(still).toMatchObject({
          scene: scene.id,
          revision: doc.revision,
          digest: yield* sceneDigest(scene),
          time: secondsAt(film.fps, request.shots[index]!.frame),
        });
        expect(still.src).toMatch(/^history\/compositions\/assets\/[a-f0-9]{64}\.jpg$/u);
        expect(yield* ws.exists(`${item.dir}/${still.src}`)).toBe(true);
        const info = yield* probe(yield* ws.regularFile(`${item.dir}/${still.src}`));

        expect(info.width).toBe(still.width);
        expect(info.height).toBe(still.height);
        expect(still.width).toBe(540);
        expect(still.height).toBe(304);
        expect(shot.frame).toBeUndefined();
      }

      expect(new Set(shots.map((shot) => shot.still!.src)).size).toBe(2);

      const canvas = saved.canvas;

      expect(canvas).toBeDefined();
      expect(rowsOf(canvas!)).toContainEqual(
        expect.objectContaining({ id: request.row.id, x: 40, y: 880, version: version.id }),
      );
      expect(canvas!.items.find((entry) => entry.id === MAIN_ROW)).toMatchObject({
        x: 0,
        y: 440,
      });
    }),
  30000,
);

live(
  "takes stills from the published video and serves the route",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const board = yield* plainProduction();
      const item = board.item;
      const film = filmFor(board.plan);

      yield* saveFilm(item, film, undefined);
      const snapshot = Option.getOrThrow(yield* liveComposition(item));
      const exportBuild = yield* exportPlan(item, snapshot.revision);

      yield* exportComposition(item, { ...exportBuild, record: true }, () => Effect.void);
      const published = Option.getOrThrow(yield* liveComposition(item));

      expect(published.published).toBeTrue();

      const baseRequest = filmRowRequest({
        production: board.production.id,
        revision: published.revision,
        plan: board.plan,
        rowId: "row-published",
      });

      const request: FilmRowRequest = {
        ...baseRequest,
        shots: [
          { ...baseRequest.shots[0]!, frame: 15 },
          { ...baseRequest.shots[1]!, frame: 44 },
        ],
      };

      const server = yield* workspaceRoutes(filmRowRoutes);

      // SAFETY: a FilmRowRequest is JSON-shaped, with optional keys omitted rather than undefined.
      const response = yield* server.sendJson(
        "POST",
        `/api/item/film-row?id=${item.id}`,
        request as Schema.JsonObject,
      );

      expect(response.status).toBe(200);
      const saved = yield* decodedOf(Planning, response);
      const version = saved.versions.at(-1)!;

      expect(version.origin).toBe("film");

      if (version.value.kind !== "board") throw new Error("Missing board");

      const wanted = [
        [200, 50, 50],
        [50, 80, 200],
      ] as const;

      for (const [index, shot] of version.value.plan.shots.entries()) {
        const still = shot.still!;

        expect(yield* ws.exists(`${item.dir}/${still.src}`)).toBe(true);
        expect(Math.max(still.width, still.height)).toBe(540);
        expect(still.time).toBe(secondsAt(film.fps, request.shots[index]!.frame));

        const rgb = yield* sampleRgb(
          yield* ws.regularFile(`${item.dir}/${still.src}`),
          `${item.dir}/review/sample-${index}.rgb`,
        );

        for (const [channel, value] of wanted[index]!.entries())
          expect(Math.abs(rgb[channel]! - value)).toBeLessThanOrEqual(24);
      }

      expect(new Set(version.value.plan.shots.map((shot) => shot.still!.src)).size).toBe(2);
      expect(rowsOf(saved.canvas!).some((row) => row.id === "row-published")).toBe(true);
    }),
  60000,
);

live(
  "refuses a row when the film changes while its stills are being made",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const board = yield* plainProduction();
      const item = board.item;
      const source = "art/block.png";

      yield* ws.mkdir(`${item.dir}/art`);
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=64x64",
        "-frames:v",
        "1",
        "-update",
        "1",
        yield* ws.abs(`${item.dir}/${source}`),
      ]);

      const withArt = (film: Composition): Composition => ({
        ...film,
        scenes: film.scenes.map((scene) => ({
          ...scene,
          layers: [
            {
              kind: "image" as const,
              id: "art",
              src: source,
              x: 120,
              y: 90,
              width: 60,
              height: 60,
            },
          ],
        })),
      });

      yield* saveFilm(item, withArt(filmFor(board.plan)), undefined);
      const doc = Option.getOrThrow(yield* liveComposition(item));

      const request = filmRowRequest({
        production: board.production.id,
        revision: doc.revision,
        plan: board.plan,
        rowId: "row-race",
      });

      const digest = yield* ws.digest(`${item.dir}/${source}`);
      const acquired = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      yield* Effect.forkScoped(
        ws.exclusive(
          "source:" + digest.slice(0, 2),
          Effect.gen(function* () {
            yield* Deferred.succeed(acquired, undefined);
            yield* Deferred.await(release);
          }),
        ),
      );
      yield* Deferred.await(acquired);

      const deriving = yield* Effect.forkScoped(
        deriveFilmRow(item.id, request).pipe(
          Effect.match({
            onSuccess: () => ({ ok: true as const }),
            onFailure: (error) => ({
              ok: false as const,
              tag: error._tag,
              message: error.message,
            }),
          }),
        ),
      );

      yield* eventually(
        Effect.map(ws.list(`${item.dir}/review/film-row`), (entries) => entries.length > 0),
      );

      yield* saveFilm(item, filmFor(board.plan), doc.revision);
      yield* Deferred.succeed(release, undefined);

      const outcome = yield* Fiber.join(deriving);

      expect(outcome).toEqual({
        ok: false,
        tag: "Conflict",
        message: "The video changed. Make the row again.",
      });
      expect((yield* readPlanning(item)).versions).toHaveLength(1);
    }),
  30000,
);

live(
  "stills for an unpublished film with music do not mix audio",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const board = yield* plainProduction();
      const item = board.item;
      const music = "art/music.wav";

      yield* ws.mkdir(`${item.dir}/art`);
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-y",
        yield* ws.abs(`${item.dir}/${music}`),
      ]);

      const film = { ...filmFor(board.plan), music: { src: music } };

      yield* saveFilm(item, film, undefined);
      const doc = Option.getOrThrow(yield* liveComposition(item));

      expect(doc.published).toBeFalse();

      const stills = yield* sceneStills(item, doc, [{ frame: 15 }, { frame: 40 }]);

      expect(stills).toHaveLength(2);

      for (const still of stills) {
        expect(still).toMatchObject({ width: 540, height: 304 });
        expect(yield* ws.exists(`${item.dir}/${still.src}`)).toBe(true);
      }

      const cache = yield* ws.list(CACHE);

      expect(cache.filter((entry) => entry.name.endsWith(".m4a"))).toEqual([]);
      expect(yield* ws.list(`${item.dir}/review/film-row`)).toEqual([]);
    }),
  30000,
);

live(
  "stills ignore an off-frame image layer whose source is missing",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const board = yield* plainProduction();
      const item = board.item;

      yield* ws.mkdir(`${item.dir}/art`);

      for (const [name, color] of [
        ["block.png", "red"],
        ["offscreen.png", "blue"],
      ] as const) {
        yield* runChecked("ffmpeg", [
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          `color=c=${color}:s=64x64`,
          "-frames:v",
          "1",
          "-update",
          "1",
          yield* ws.abs(`${item.dir}/art/${name}`),
        ]);
      }

      const film = filmFor(board.plan);

      const withLayers: Composition = {
        ...film,
        scenes: film.scenes.map((scene, index) =>
          index === 0
            ? {
                ...scene,
                layers: [
                  {
                    kind: "image" as const,
                    id: "block",
                    src: "art/block.png",
                    x: 320,
                    y: 180,
                    width: 64,
                    height: 64,
                  },
                  {
                    kind: "image" as const,
                    id: "offscreen",
                    src: "art/offscreen.png",
                    x: 320,
                    y: 180,
                    width: 64,
                    height: 64,
                    from: 0,
                    until: 5,
                  },
                ],
              }
            : scene,
        ),
      };

      yield* saveFilm(item, withLayers, undefined);
      yield* ws.remove(`${item.dir}/art/offscreen.png`);

      const doc = Option.getOrThrow(yield* liveComposition(item));
      const stills = yield* sceneStills(item, doc, [{ frame: 15 }]);

      expect(stills).toHaveLength(1);
      expect(stills[0]).toMatchObject({ width: 540, height: 304 });
      expect(yield* ws.exists(`${item.dir}/${stills[0]!.src}`)).toBe(true);
    }),
  30000,
);

it.live("a new style frame drops the cut's film still", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Still" });
    const scratch = `${item.dir}/review/seed.png`;

    yield* ws.writeText(scratch, "pinned artwork");
    const digest = yield* ws.digest(scratch);
    const asset = `history/compositions/assets/${digest}.png`;

    yield* ws.copy(scratch, `${item.dir}/${asset}`);
    yield* ws.remove(scratch);

    const frame: StyleFrame = {
      width: 180,
      height: 320,
      background: "#101010",
      layers: [{ kind: "image", id: "paint", src: asset, x: 90, y: 160, width: 90, height: 60 }],
    };

    const still: FilmStill = {
      src: asset,
      width: 180,
      height: 320,
      scene: "b",
      revision: "revision-1",
      digest: "b".repeat(64),
      time: 0,
    };

    const plan: Concept = {
      title: "Harbor",
      why: "Quiet",
      shots: [
        {
          id: "a",
          seconds: 2,
          sketch: "🌊",
          visual: "Pier",
          line: "Go",
          purpose: "Opening",
          frame,
        },
        { id: "b", seconds: 2, sketch: "🌱", visual: "Boat", line: "Stay", purpose: "Next", still },
      ],
    };

    const edit: StoryboardEdit = { styleFrames: true, selected: [2], plan };

    const proposal: FrameProposal = {
      number: 2,
      width: 180,
      height: 320,
      background: "#223344",
      visual: "New boat",
      layers: [{ id: "paint", src: asset }],
    };

    const after = yield* colorBoard(item, "req-1", edit, [proposal], false);

    expect(after.shots[0]).toEqual(plan.shots[0]);
    expect(after.shots[1]).toMatchObject({
      id: "b",
      visual: "New boat",
      frame: { background: "#223344" },
    });
    expect(Object.hasOwn(after.shots[1]!, "still")).toBe(false);
  }),
);
