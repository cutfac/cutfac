import { expect, test } from "bun:test";

import { Effect, Option } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { exportComposition, exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { verifyItem } from "../src/core/verify.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const video: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const film = (background: string) =>
  defineVideo({
    version: 1,
    output: "Movie.mp4",
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    scenes: [
      { id: "intro", frames: 30, background, layers: [] },
      { id: "end", frames: 30, background: "#123456", layers: [] },
    ],
  });

const exportFilm = Effect.fnUntraced(function* (id: string, next: ReturnType<typeof film>) {
  const item = yield* getItem(id);
  const before = yield* liveComposition(item);
  yield* saveFilm(item, next, Option.getOrUndefined(Option.map(before, (doc) => doc.revision)));
  const current = Option.getOrThrow(yield* liveComposition(item));
  const plan = yield* exportPlan(item, current.revision);
  yield* exportComposition(item, plan, () => Effect.void);

  return current;
});

it.live("fails when an item has no video yet", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Empty" });
    const reports = yield* verifyItem(item.id);

    expect(reports).toHaveLength(1);
    expect(reports[0]?.file).toBe("(none)");
    expect(reports[0]?.ok).toBe(false);
    expect(reports[0]?.checks.find((check) => check.name === "exists")?.ok).toBe(false);
  }),
);

it.live("reports a film's missing output even when other videos exist", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Unrendered" });

    yield* ws.writeText(`${item.dir}/other.mp4`, "not a video");
    yield* saveFilm(item, film("#112233"), undefined);
    const reports = yield* verifyItem(item.id);
    const output = reports.find((report) => report.file === "Movie.mp4");

    const other = reports.find((report) => report.file === "other.mp4");

    expect(output?.ok).toBe(false);
    expect(output?.checks).toEqual([
      {
        name: "exists",
        ok: false,
        detail: "No Movie.mp4 yet. Render it only when the user asked for the MP4.",
      },
    ]);
    expect(other?.ok).toBe(false);
    expect(other?.checks.find((check) => check.name === "probe")?.ok).toBe(false);
  }),
);

video(
  "passes an exported film's frames and latest edit checks",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Rendered" });

      yield* exportFilm(item.id, film("#112233"));
      const reports = yield* verifyItem(item.id);
      const output = reports.find((report) => report.file === "Movie.mp4");

      expect(output?.ok).toBe(true);
      expect(output?.checks.find((check) => check.name === "frames")?.ok).toBe(true);
      expect(output?.checks.find((check) => check.name === "latest edit")?.ok).toBe(true);
      expect(reports.every((report) => report.ok)).toBe(true);
    }),
  20_000,
);

video(
  "flags an exported MP4 as stale after the film changes",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Stale" });
      const rendered = yield* exportFilm(item.id, film("#112233"));

      yield* saveFilm(item, film("#445566"), rendered.revision);
      const reports = yield* verifyItem(item.id);
      const output = reports.find((report) => report.file === "Movie.mp4");

      expect(output?.ok).toBe(false);
      expect(output?.checks.find((check) => check.name === "latest edit")).toEqual({
        name: "latest edit",
        ok: false,
        detail:
          "composition.json changed since this MP4 was rendered. Render again before delivering this MP4.",
      });
      expect(output?.checks.find((check) => check.name === "frames")?.ok).toBe(true);
    }),
  20_000,
);
