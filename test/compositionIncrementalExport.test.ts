import { expect } from "bun:test";

import { Effect, Layer, Option } from "effect";

import { COMPOSITION_COMMAND, defineVideo } from "../src/core/composition.ts";
import { exportPlan } from "../src/core/compositionExport.ts";
import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { makeRenders } from "../src/core/render.ts";
import { Workspace } from "../src/core/workspace.ts";
import { caption, cut, live, publish } from "./compositionTimingSupport.ts";

live(
  "editing a title in a long shot reuses the other chunks and one continuous soundtrack",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Local edits" });
      const ws = yield* Workspace;
      const src = "source.mp4";
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=160x90:r=30:d=12",
        "-f",
        "lavfi",
        "-i",
        "sine=f=1000:r=48000:d=12",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        yield* ws.abs(`${item.dir}/${src}`),
      ]);

      const film = (from: number, text: string) => ({
        ...cut([]),
        scenes: [
          {
            id: "scene",
            frames: 360,
            background: "#000000",
            layers: [caption(from, text)],
            video: { src },
          },
        ],
      });

      yield* publish(item, film(90, "A"));
      const changed = yield* publish(item, film(90, "B"));
      expect(changed.encoded).toBe(90);
      expect(changed.mixed).toBe(false);
      const moved = yield* publish(item, film(105, "B"));
      expect(moved.encoded).toBe(180);
      expect(moved.mixed).toBe(false);
      const restored = yield* publish(item, film(90, "A"));
      expect(restored.encoded).toBe(0);
    }),
  20000,
);

live(
  "two concurrent editors in the same workspace share a single encode for identical footage",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const other = yield* Layer.build(Workspace.layer(ws.root));

      const [a, b] = yield* Effect.all([
        createItem({ title: "Project A" }),
        createItem({ title: "Project B" }),
      ]);

      const scene = defineVideo({ ...cut([caption(0)], 90), width: 1080, height: 1920 });

      const [one, two] = yield* Effect.all(
        [publish(a, scene), publish(b, scene).pipe(Effect.provideContext(other))],
        { concurrency: 2 },
      );

      expect(one.encoded + two.encoded).toBe(90);
      expect(yield* ws.digest(one.output)).toBe(yield* ws.digest(two.output));
    }),
  20000,
);

live(
  "a requested download finishes for its captured edit without publishing over a newer edit",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Latest" });
      yield* saveFilm(item, cut([caption(0, "Before")]), undefined);
      const before = Option.getOrThrow(yield* liveComposition(item));
      const plan = yield* exportPlan(item, before.revision);
      const jobs = yield* makeRenders;
      const request = { item: item.id, command: COMPOSITION_COMMAND };
      yield* jobs.start({ ...request, composition: { ...plan, download: before } });
      yield* saveFilm(item, cut([caption(0, "After")]), before.revision);
      const ready = Option.getOrThrow(yield* jobs.wait(item.id, "5 seconds"));
      expect(ready.status).toBe("done");
      const ws = yield* Workspace;
      expect(yield* ws.exists(item.dir + "/Master.mp4")).toBeFalse();
      const digest = Option.getOrThrow(Option.fromUndefinedOr(ready.digest));
      expect(yield* ws.digest(item.dir + "/" + ready.output)).toBe(digest);
      const current = Option.getOrThrow(yield* liveComposition(item));
      yield* jobs.start({ ...request, composition: yield* exportPlan(item, current.revision) });
      expect(Option.getOrThrow(yield* jobs.wait(item.id, "5 seconds")).status).toBe("done");
      expect(yield* ws.digest(item.dir + "/Master.mp4")).not.toBe(digest);
      expect(
        Option.getOrThrow(yield* liveComposition(yield* getItem(item.id))).published,
      ).toBeTrue();
    }),
  15000,
);
