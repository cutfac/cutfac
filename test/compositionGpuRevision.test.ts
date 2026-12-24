import { expect } from "bun:test";

import { Effect, Option } from "effect";

import { changedRanges, defineVideo, layerSources } from "../src/core/composition.ts";
import { MAX_MODEL_BYTES } from "../src/core/compositionModel.ts";
import {
  assetFile,
  describeFilm,
  openRevision,
  pinSource,
  rememberRevision,
} from "../src/core/compositionRevision.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { readHistory } from "../src/core/historyStore.ts";
import { ownerOf } from "../src/core/itemRevision.ts";
import { createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const original = '{"asset":{"version":"2.0"},"scenes":[{"name":"Car"}],"scene":0}';

const road = '{"asset":{"version":"2.0"},"scenes":[{"name":"Road"}],"scene":0}';

const external = '{"asset":{"version":"2.0"},"buffers":[{"byteLength":4,"uri":"car.bin"}]}';

const movie = (src: string) =>
  defineVideo({
    version: 1,
    output: "out.mp4",
    width: 100,
    height: 100,
    fps: { num: 30, den: 1 },
    scenes: [
      {
        id: "race",
        frames: 60,
        background: "#123456",
        layers: [
          {
            id: "track",
            kind: "scene3d",
            x: 50,
            y: 50,
            width: 100,
            height: 100,
            camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
            objects: [{ id: "red", kind: "glb", src }],
          },
        ],
      },
    ],
  });

it.live("a rejected model leaves no pin or first draft and can be fixed in place", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Model validation" });
    const src = "car.gltf";
    const path = `${item.dir}/${src}`;
    yield* ws.writeText(path, external);
    const pin = `${item.dir}/${assetFile(yield* ws.digest(path), src)}`;
    const film = movie(src);
    const failure = yield* Effect.flip(saveFilm(item, film, undefined));

    expect(failure.message).toContain("self-contained");
    expect(yield* ws.exists(pin)).toBe(false);
    expect(yield* ws.exists(`${item.dir}/history/compositions/first.json`)).toBe(false);
    expect(yield* ws.exists(`${item.dir}/composition.json`)).toBe(false);
    yield* ws.writeText(path, original);
    yield* saveFilm(item, film, undefined);
    expect(yield* ws.exists(`${item.dir}/composition.json`)).toBe(true);
  }),
);

it.live("an owner change during model validation leaves the replacement item without pins", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Before" });
    yield* ws.writeText(`${item.dir}/car.gltf`, original);

    const failure = yield* Effect.flip(
      saveFilm(item, movie("car.gltf"), undefined, undefined, undefined, {
        owner: ownerOf(item),
      }).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          peekBytes: (path, limit) =>
            ws
              .peekBytes(path, limit)
              .pipe(
                Effect.tap(() =>
                  ws.writeText(
                    `${item.dir}/item.yaml`,
                    "title: Replacement\nstatus: drafting\ncreated: replacement\n",
                  ),
                ),
              ),
        }),
      ),
    );

    expect(failure._tag).toBe("StaleRevision");
    expect(failure).toMatchObject({ part: "owner" });
    expect(yield* ws.exists(`${item.dir}/history/compositions/assets`)).toBe(false);
    expect(yield* ws.exists(`${item.dir}/composition.json`)).toBe(false);
  }),
);

it.live("relinking a corrupt outside draft skips only that draft and never pins its bytes", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Relink" });
    const src = "car.gltf";
    const path = `${item.dir}/${src}`;
    yield* ws.writeText(path, original);
    const first = yield* saveFilm(item, movie(src), undefined);
    yield* ws.writeText(path, external);
    const broken = Option.getOrThrow(yield* liveComposition(item));
    const pin = `${item.dir}/${assetFile(yield* ws.digest(path), src)}`;
    yield* ws.writeText(`${item.dir}/new.gltf`, road);
    const fixed = yield* saveFilm(item, movie("new.gltf"), broken.revision);
    expect(Option.getOrThrow(yield* liveComposition(item)).revision).toBe(fixed);
    expect((yield* readHistory(item)).versions.map((v) => v.revision)).toEqual([first, fixed]);
    expect(yield* ws.exists(pin)).toBe(false);
  }),
);

it.live("relinking cannot discard an outside model that changes during capture", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Concurrent relink" });
    const path = `${item.dir}/car.gltf`;
    yield* ws.writeText(path, original);
    yield* saveFilm(item, movie("car.gltf"), undefined);
    yield* ws.writeText(path, external);
    const broken = Option.getOrThrow(yield* liveComposition(item));
    yield* ws.writeText(`${item.dir}/new.gltf`, road);
    const old = yield* ws.regularFile(path);

    const failure = yield* Effect.flip(
      saveFilm(item, movie("new.gltf"), broken.revision).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          importFile: (source, dest) =>
            source === old
              ? ws.importFile(source, dest).pipe(Effect.andThen(ws.writeText(path, original)))
              : ws.importFile(source, dest),
        }),
      ),
    );

    expect(failure._tag).toBe("Conflict");
    expect(Option.getOrThrow(yield* liveComposition(item)).film).toEqual(broken.film);
  }),
);

it.live("an oversized model is rejected from metadata before hashing or staging it", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = { dir: "studio" };
    const src = "large.gltf";
    const path = `${item.dir}/${src}`;
    yield* ws.writeText(path, original);
    const stamp = yield* ws.identity(path);

    const failure = yield* Effect.flip(
      pinSource(item, src, stamp).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          stat: (file) =>
            file === path ? Effect.succeed({ size: MAX_MODEL_BYTES + 1, mtime: 0 }) : ws.stat(file),
          digest: () => Effect.die("Oversized model was hashed"),
        }),
      ),
    );

    expect(failure.message).toContain("128 MiB");
    expect(yield* ws.exists(`${item.dir}/history/compositions/assets`)).toBe(false);
  }),
);

it.live("a preexisting matching digest cannot bypass model validation", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = { dir: "studio" };
    const src = "legacy.GLB";
    const path = `${item.dir}/${src}`;
    yield* ws.writeText(path, external);
    const pin = `${item.dir}/${assetFile(yield* ws.digest(path), src)}`;
    yield* ws.writeText(pin, external);
    const failure = yield* Effect.flip(pinSource(item, src, yield* ws.identity(path)));
    expect(failure.message).toContain("self-contained");
  }),
);

it.live("reopening a revision restores only replaced models, including repeated references", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = { dir: "studio" };
    yield* ws.safeDirectory(item.dir);
    yield* ws.writeText("studio/car.gltf", original);
    yield* ws.writeText("studio/road.gltf", road);

    const film = defineVideo({
      version: 1,
      output: "out.mp4",
      width: 100,
      height: 100,
      fps: { num: 30, den: 1 },
      scenes: [
        { id: "intro", frames: 10, background: "#123456", layers: [] },
        {
          id: "race",
          frames: 60,
          background: "#123456",
          layers: [
            {
              id: "track",
              kind: "scene3d",
              camera: { fov: 45, position: [0, 0, 5], target: [0, 0, 0] },
              from: 3,
              until: 31,
              x: 50,
              y: 50,
              width: 100,
              height: 100,
              objects: [
                { id: "red", kind: "glb", src: "car.gltf" },
                { id: "road", kind: "glb", src: "road.gltf" },
                { id: "blue", kind: "glb", src: "car.gltf", clipSpeed: 2 },
              ],
            },
          ],
        },
      ],
    });

    const before = yield* describeFilm(item, film);
    yield* rememberRevision(item, before);
    yield* ws.writeText("studio/car.gltf", road);
    const current = yield* describeFilm(item, film);
    expect(current.revision).not.toBe(before.revision);
    expect(changedRanges(film, film, new Set(["car.gltf"]))).toEqual([{ from: 13, until: 41 }]);
    const saved = yield* openRevision(item, before.revision);
    const [first, middle, last] = layerSources(saved.film.scenes[1]!.layers[0]!);
    expect(middle).toBe("road.gltf");
    expect(first).toBe(last);
    expect(yield* ws.readText(`studio/${first}`)).toBe(original);
    expect(yield* ws.readText("studio/car.gltf")).toBe(road);
  }),
);
