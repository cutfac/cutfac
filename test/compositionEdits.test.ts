import { expect, test } from "bun:test";

import { Effect, Option, Schema } from "effect";

import { LiveComposition, defineVideo, type Composition } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, loadFilm, saveFilm } from "../src/core/compositionStore.ts";
import { pickVariant, requestEdit, resolveEdit, restoreBefore } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { undo, redo } from "../src/core/history.ts";
import { createItem, getItem, type Item } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf, jsonOf } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const video: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const red = "#ff0000";

const blue = "#0000ff";

const green = "#00ff00";

const make = (background: string) =>
  defineVideo({
    version: 1,
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    output: "Master.mp4",
    scenes: [{ id: "intro", frames: 30, background, layers: [] }],
  });

const change = Effect.fnUntraced(function* (item: Item, film: Composition, publish = false) {
  const current = yield* getItem(item.id);
  const before = yield* liveComposition(current);
  yield* saveFilm(current, film, Option.getOrUndefined(Option.map(before, (d) => d.revision)));
  const next = Option.getOrThrow(yield* liveComposition(current));

  if (publish) {
    const plan = yield* exportPlan(current, next.revision);
    yield* exportComposition(current, { ...plan, record: true }, () => Effect.void);
  }

  return next;
});

video(
  "undo after a draft lands on the last published edit, redo recovers the draft without replacing the master",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "History" });
      yield* change(item, make(red), true);
      yield* change(item, make(blue), true);
      const output = `${item.dir}/Master.mp4`;
      const digest = yield* ws.digest(output);
      yield* change(item, make(green));
      yield* undo(item.id);
      expect(yield* loadFilm(item)).toEqual(make(blue));
      yield* redo(item.id);
      expect(yield* loadFilm(item)).toEqual(make(green));
      expect(yield* ws.digest(output)).toEqual(digest);
      yield* undo(item.id);
      yield* undo(item.id);
      expect(yield* loadFilm(item)).toEqual(make(red));
      yield* change(item, make(green));
      expect((yield* Effect.flip(redo(item.id))).message).toContain("Nothing to redo");
    }),
  20000,
);

video(
  "undo relinks the audio without publishing until export and leaves redo available",
  () =>
    Effect.gen(function* () {
      const { sendJson } = yield* boardServer();
      const item = yield* createItem({ title: "Return" });
      const ws = yield* Workspace;
      const path = `${item.dir}/music.wav`;
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=duration=1",
        yield* ws.abs(path),
      ]);
      yield* change(item, { ...make(red), music: { src: "music.wav" } });
      yield* change(item, make(blue), true);
      yield* ws.remove(path);
      const result = yield* sendJson("POST", "/api/item/history/undo?id=return", {});
      expect(result.status).toBe(200);
      const draft = Option.getOrThrow(yield* liveComposition(item));
      expect(draft.published).toBeFalse();

      const exported = yield* sendJson("POST", "/api/item/composition/download?id=return", {
        revision: draft.revision,
        focus: 0,
      });

      const { file } = yield* decodedOf(Schema.Struct({ file: Schema.String }), exported);
      expect(yield* ws.digest(file)).toBe(yield* ws.digest(item.dir + "/Master.mp4"));
      expect(Option.getOrThrow(yield* liveComposition(item)).published).toBeTrue();
      yield* redo(item.id);
      expect(yield* loadFilm(item)).toEqual(make(blue));
    }),
  15000,
);

video(
  "the selected frame and clip both show the unpublished edit the user marked",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Selection" });
      yield* change(item, make(red), true);
      const edit = yield* change(item, make(blue));

      const { feedback } = yield* requestEdit(item.id, {
        body: "Choose blue",
        media: edit.film.output,
        timecode: 0,
        end: 0.7,
        region: { at: 0.4, x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      });

      for (const file of [feedback.context?.frame, feedback.context?.clip]) {
        const out = yield* ws.abs("color.raw");
        yield* runChecked("ffmpeg", [
          "-y",
          "-loglevel",
          "error",
          "-i",
          yield* ws.abs(`${item.dir}/${file}`),
          "-vf",
          "crop=2:2:80:46",
          "-frames:v",
          "1",
          "-pix_fmt",
          "rgb24",
          "-f",
          "rawvideo",
          out,
        ]);
        const rgb = yield* ws.peekBytes(out, 12);
        expect(rgb[2]).toBeGreaterThan(240);
      }
    }),
  20000,
);

it.live("three draft takes can be compared, picked, switched and undone without an MP4", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Takes" });
    const { id } = item;
    yield* change(item, make(red));
    const { feedback } = yield* requestEdit(id, { body: "Colour choices", variants: 3 });
    const choices = [];

    for (const color of [green, blue, "#ffffff"]) {
      const live = yield* change(item, make(color));
      const { variant } = yield* saveVariant(id, feedback.id, color, undefined, live.revision);
      choices.push(variant.id);
    }

    yield* resolveEdit(id, feedback.id, "Choose");
    expect(yield* loadFilm(item)).toEqual(make(red));
    yield* pickVariant(id, feedback.id, choices[0] ?? "");
    expect(yield* loadFilm(item)).toEqual(make(green));
    yield* pickVariant(id, feedback.id, choices[1] ?? "");
    expect(yield* loadFilm(item)).toEqual(make(blue));
    yield* undo(id);
    expect(yield* loadFilm(item)).toEqual(make(green));
    expect((yield* getItem(id)).doc.feedback[0]?.variants?.picked).toBe(green);
    yield* restoreBefore(id, feedback.id);
    expect(yield* loadFilm(item)).toEqual(make(red));
    expect((yield* getItem(id)).media).toEqual([]);
  }),
);

const cut = (src: string) => ({ ...make(red), music: { src } });

video("a source replaced at lock acquisition refuses the first full-film edit", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Footage" });
    const file = `${item.dir}/raw.mp4`;

    for (const color of ["red", "blue"])
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=${color}:s=160x90`,
        "-frames:v",
        "30",
        yield* ws.abs(color === "red" ? file : "new.mp4"),
      ]);

    const api = yield* boardServer().pipe(
      Effect.provideService(Workspace, {
        ...ws,
        claimFolder: (path) =>
          Effect.andThen(
            path.includes("/compositions/") && path.endsWith(".lock")
              ? ws.copy("new.mp4", file)
              : Effect.void,
            ws.claimFolder(path),
          ),
      }),
    );

    const open = () =>
      api
        .send(`/api/item/composition/source?id=${item.id}&media=raw.mp4`)
        .pipe(Effect.flatMap((response) => decodedOf(LiveComposition, response)));

    const original = yield* open();

    const response = yield* api.sendJson("POST", `/api/item/composition?id=${item.id}`, {
      source: "raw.mp4",
      revision: original.revision,
      film: original.film,
    });

    const current = yield* open();
    expect(current.revision).not.toBe(original.revision);
    expect(response.status).toBe(409);
    expect(yield* jsonOf(response)).toMatchObject({
      stale: { part: "film", current: current.revision },
    });
    expect(yield* ws.exists(`${item.dir}/history/compositions/first.json`)).toBe(false);
  }),
);

it.live("an edit can relink a missing reference and undo keeps the actual source bytes", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Relink" });
    const src = "references/voice.wav";
    const replacement = "references/new.wav";
    yield* ws.writeText(`${item.dir}/${src}`, "earlier sound");
    yield* change(item, cut(src));
    yield* ws.remove(`${item.dir}/${src}`);
    yield* ws.writeText(`${item.dir}/${replacement}`, "replacement");
    yield* change(item, cut(replacement));
    yield* undo(item.id);
    const restored = yield* loadFilm(item);
    expect(yield* ws.readText(`${item.dir}/${restored.music?.src}`)).toBe("earlier sound");
    expect(yield* ws.exists(`${item.dir}/${src}`)).toBe(false);
  }),
);

video(
  "opening an existing MP4 for captions is transient, its first save can be undone and the original stays intact",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Footage" });
      const path = `${item.dir}/raw.mp4`;
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=r=30000/1001:s=160x90",
        "-frames:v",
        "90",
        "-c:v",
        "libx264",
        yield* ws.abs(path),
      ]);
      const checksum = yield* ws.digest(path);
      const api = yield* boardServer();
      const url = `/api/item/composition?id=${item.id}`;
      const open = yield* api.send(`/api/item/composition/source?id=${item.id}&media=raw.mp4`);
      expect(open.status).toBe(200);
      const base = yield* decodedOf(LiveComposition, open);
      expect(base.film.fps).toEqual({ num: 30000, den: 1001 });
      expect(base.film.output).not.toBe("raw.mp4");
      expect(yield* ws.exists(`${item.dir}/composition.json`)).toBe(false);

      const film = {
        ...base.film,
        scenes: base.film.scenes.map((scene) => ({
          ...scene,
          layers: [
            {
              kind: "text",
              id: "title",
              size: 24,
              text: "hello",
              x: 80,
              y: 45,
              color: "#ffffff",
              from: 5,
              until: 11,
            },
          ],
        })),
      };

      const body = { source: "raw.mp4", revision: base.revision, film };
      const save = yield* api.sendJson("POST", url, body);
      expect(save.status).toBe(200);
      const draft = yield* decodedOf(LiveComposition, save);
      expect(draft.changes).toEqual([{ from: 5, until: 11 }]);
      expect((yield* api.sendJson("POST", url, body)).status).toBe(409);
      yield* undo(item.id);
      expect(yield* loadFilm(item)).toEqual(base.film);
      expect(yield* ws.digest(path)).toBe(checksum);
    }),
  15000,
);

it.live("a new project can compare drafts before it has a film and undo a later switch", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "First takes" });
    const { id } = item;
    const { feedback } = yield* requestEdit(id, { body: "Make two versions", variants: 2 });
    const options = [];

    for (const color of [red, blue]) {
      const live = yield* change(item, make(color));
      const { variant } = yield* saveVariant(id, feedback.id, color, undefined, live.revision);
      options.push(variant.id);
    }

    yield* resolveEdit(id, feedback.id, "Ready");
    expect(Option.isNone(yield* liveComposition(item))).toBeTrue();
    yield* pickVariant(id, feedback.id, options[0] ?? "");
    yield* pickVariant(id, feedback.id, options[1] ?? "");
    yield* undo(id);
    expect(yield* loadFilm(item)).toEqual(make(red));
    expect((yield* getItem(id)).doc.feedback[0]?.variants?.picked).toBe(red);
    expect((yield* Effect.flip(undo(id))).message).toContain("Nothing to undo");
  }),
);

it.live("undo preserves a file edit made between app edits, and redo returns to that draft", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "External edit" });
    const ws = yield* Workspace;
    yield* change(item, make(red));
    yield* change(item, make(blue));
    yield* ws.writeText(`${item.dir}/composition.json`, JSON.stringify(make(green)));
    yield* undo(item.id);
    expect(yield* loadFilm(item)).toEqual(make(blue));
    yield* redo(item.id);
    expect(yield* loadFilm(item)).toEqual(make(green));
    yield* ws.writeText(`${item.dir}/composition.json`, JSON.stringify(make(red)));
    yield* change(item, make(blue));
    yield* undo(item.id);
    expect(yield* loadFilm(item)).toEqual(make(red));
  }),
);

video(
  "scrubbing draws the requested interval and never replays it after the footage changes",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Scrub" });
      const src = "clip.mp4";
      const path = `${item.dir}/${src}`;
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=160x90:r=30:d=4",
        "-vf",
        "drawbox=color=white:t=fill:enable='gte(t,3)'",
        "-c:v",
        "libx264",
        yield* ws.abs(path),
      ]);
      const identity = (rel: string) => Effect.map(ws.digest(rel), (digest) => "v1-" + digest);

      const app = yield* boardServer().pipe(
        Effect.provideService(Workspace, {
          ...ws,
          fastIdentity: (rel) => Effect.asSome(identity(rel)),
        }),
      );

      const request = { src, page: 1, stamp: yield* identity(path) };
      const fetchSheet = app.sendJson("POST", `/api/item/composition/scrub?id=${item.id}`, request);

      const sheetLevels = Effect.fn(function* (response: Response, grid: string) {
        expect(response.status).toBe(200);
        yield* ws.writeBytes("sheet.jpg", yield* Effect.promise(() => response.bytes()));
        const data = yield* ws.abs("levels.raw");
        yield* runChecked("ffmpeg", [
          "-v",
          "error",
          "-i",
          yield* ws.abs("sheet.jpg"),
          "-vf",
          `scale=${grid}:flags=neighbor`,
          "-y",
          "-pix_fmt",
          "gray",
          "-f",
          "rawvideo",
          data,
        ]);

        return yield* ws.peekBytes(data, 40);
      });

      const signal = yield* sheetLevels(yield* fetchSheet, "6:5");

      expect(signal[4]).toBeLessThan(20);
      expect(signal[24]).toBeGreaterThan(235);

      const overview = yield* app.sendJson("POST", `/api/item/composition/scrub?id=${item.id}`, {
        ...request,
        page: 0,
        overview: true,
      });

      const coarse = yield* sheetLevels(overview, "12:10");
      expect(coarse[29]).toBeLessThan(20);
      expect(coarse[30]).toBeGreaterThan(235);
      yield* ws.writeText(path, "replacement");
      expect((yield* fetchSheet).status).toBe(409);
    }),
  15000,
);

const picture = (src: string, start: string) =>
  runChecked("ffmpeg", [
    "-v",
    "error",
    "-ss",
    start,
    "-i",
    src,
    "-map",
    "0:v",
    "-frames:v",
    "1",
    "-pix_fmt",
    "rgb24",
    "-f",
    "hash",
    "-",
  ]);

video(
  "a selection inside a published shot gives the agent the exact master frame and no extra frames",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Cutaway" });

      const moving = {
        id: "square",
        kind: "box" as const,
        x: 17,
        y: 35,
        toX: 134,
        toY: 54,
        color: "#f9e7ba",
        width: 34,
        height: 26,
      };

      const film = {
        ...make(red),
        scenes: [{ id: "intro", frames: 30, background: "#141a30", layers: [moving] }],
      };

      yield* change(item, film, true);

      const { feedback } = yield* requestEdit(item.id, {
        media: film.output,
        body: "Change these frames",
        timecode: 0.4,
        end: 0.8,
      });

      const file = (name: string | undefined) => ws.regularFile(`${item.dir}/${name}`);

      const expected = yield* picture(yield* file(film.output), "0.4");
      expect(yield* picture(yield* file(feedback.context?.frame), "0")).toEqual(expected);

      const frames = yield* runChecked("ffprobe", [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=nb_frames",
        "-of",
        "csv=p=0",
        yield* file(feedback.context?.clip),
      ]);

      expect(frames.trim()).toBe("12");
    }),
  15000,
);
