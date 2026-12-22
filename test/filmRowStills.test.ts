import { expect, test } from "bun:test";

import { Deferred, Effect, Fiber, Option, Predicate, Schema } from "effect";
import { ChildProcessSpawner } from "effect/process";

import { secondsAt, type Composition } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { CACHE } from "../src/core/compositionScheduler.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { deriveFilmRow } from "../src/core/filmRow.ts";
import type { FilmRowRequest } from "../src/core/filmRowSchema.ts";
import { sceneStills, stageSceneStills } from "../src/core/filmRowStills.ts";
import { staleRevision } from "../src/core/itemRevision.ts";
import { probe } from "../src/core/media.ts";
import { Planning } from "../src/core/planning.ts";
import { MAIN_ROW, rowsOf } from "../src/core/planningCanvas.ts";
import { readPlanning } from "../src/core/planningStore.ts";
import { runChecked } from "../src/core/process.ts";
import { sceneDigest } from "../src/core/sceneDigest.ts";
import { Workspace } from "../src/core/workspace.ts";
import { STATE_DIR } from "../src/core/workspaceRoot.ts";
import { filmRowRoutes } from "../src/server/filmRow.ts";
import { testEffect } from "./effect.ts";
import { filmFor, filmRowRequest, plainProduction } from "./filmRowFixtures.ts";
import { itemFiles } from "./itemFiles.ts";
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

      const { planning: saved } = yield* decodedOf(
        Schema.Struct({ planning: Planning, revision: Schema.String }),
        response,
      );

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
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const board = yield* plainProduction();
      const item = board.item;
      const film = filmFor(board.plan);

      yield* saveFilm(item, film, undefined);
      const doc = Option.getOrThrow(yield* liveComposition(item));

      const request = filmRowRequest({
        production: board.production.id,
        revision: doc.revision,
        plan: board.plan,
        rowId: "row-race",
      });

      const rendering = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      let paused = false;

      const pausing = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (
            !paused &&
            Predicate.isTagged(command, "StandardCommand") &&
            command.command === "ffmpeg"
          ) {
            paused = true;
            yield* Deferred.succeed(rendering, undefined);
            yield* Deferred.await(resume);
          }

          return yield* spawner.spawn(command);
        }),
      );

      const deriving = yield* Effect.forkScoped(
        deriveFilmRow(item.id, request).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, pausing),
          Effect.match({
            onSuccess: () => ({ ok: true as const }),
            onFailure: (error) => ({
              ok: false as const,
              error,
            }),
          }),
        ),
      );

      yield* Effect.raceFirst(
        Deferred.await(rendering),
        Effect.andThen(Fiber.await(deriving), Effect.die("The row finished without making stills")),
      );

      const recolored = film.scenes.map((scene) => ({ ...scene, background: "#20a040" }));

      const current = yield* saveFilm(item, { ...film, scenes: recolored }, doc.revision);
      const before = yield* itemFiles(item.id);
      yield* Deferred.succeed(resume, undefined);

      const outcome = yield* Fiber.join(deriving);

      expect(outcome).toStrictEqual({
        ok: false,
        error: staleRevision("film", current),
      });
      expect((yield* readPlanning(item)).versions).toHaveLength(1);
      expect(yield* itemFiles(item.id)).toEqual(before);
      expect(yield* (yield* Workspace).list(`${STATE_DIR}/film-row`)).toEqual([]);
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

      const stills = yield* Effect.scoped(
        Effect.gen(function* () {
          const staged = yield* stageSceneStills(item, doc, [{ frame: 15 }, { frame: 40 }]);

          for (const still of staged.stills)
            expect(yield* ws.exists(`${item.dir}/${still.src}`)).toBe(false);
          yield* staged.publish;

          return staged.stills;
        }),
      );

      expect(stills).toHaveLength(2);

      for (const still of stills) {
        expect(still).toMatchObject({ width: 540, height: 304 });
        expect(yield* ws.exists(`${item.dir}/${still.src}`)).toBe(true);
      }

      const cache = yield* ws.list(CACHE);

      expect(cache.filter((entry) => entry.name.endsWith(".m4a"))).toEqual([]);
      expect(yield* ws.list(`${item.dir}/review/film-row`)).toEqual([]);
      expect(yield* ws.list(`${STATE_DIR}/film-row`)).toEqual([]);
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
