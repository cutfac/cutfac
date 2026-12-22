import { expect, test } from "bun:test";

import { Effect, Option, Ref } from "effect";

import { LiveComposition } from "../src/core/composition.ts";
import { liveComposition } from "../src/core/compositionStore.ts";
import { createItem } from "../src/core/items.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf, jsonOf } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const video: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

// Regression: a video replaced while its source film was being read took the first edit of the
// footage opened on the video before it; both board edit routes save through saveSource.
video("a video replaced while the source is read refuses the first edit of that footage", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Footage" });
    const file = `${item.dir}/raw.mp4`;
    yield* runChecked("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=red:s=160x90",
      "-frames:v",
      "30",
      yield* ws.abs(file),
    ]);

    const editing = yield* Ref.make(false);
    const replaced = yield* Ref.make(false);

    // Another window saves a new video over the id while this edit reads the footage.
    const replace = Effect.gen(function* () {
      if ((yield* Ref.get(editing)) && !(yield* Ref.getAndSet(replaced, true)))
        yield* ws.writeText(
          `${item.dir}/item.yaml`,
          "title: Replacement\nstatus: drafting\ncreated: replacement\n",
        );
    });

    const api = yield* boardServer().pipe(
      Effect.provideService(Workspace, {
        ...ws,
        regularFile: (path) =>
          path === file ? Effect.tap(ws.regularFile(path), () => replace) : ws.regularFile(path),
      }),
    );

    const opened = yield* decodedOf(
      LiveComposition,
      yield* api.send(`/api/item/composition/source?id=${item.id}&media=raw.mp4`),
    );

    yield* Ref.set(editing, true);

    const response = yield* api.sendJson("POST", `/api/item/composition?id=${item.id}`, {
      source: "raw.mp4",
      revision: opened.revision,
      film: opened.film,
      ifMatch: { owner: item.doc.created ?? "" },
    });

    expect(yield* Ref.get(replaced)).toBe(true);
    expect(response.status).toBe(409);
    expect(yield* jsonOf(response)).toMatchObject({
      stale: { part: "owner", current: "replacement" },
    });
    expect(yield* liveComposition(item)).toEqual(Option.none());
  }),
);
