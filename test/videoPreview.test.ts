import { expect } from "bun:test";

import { Effect, Layer } from "effect";

import { createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardServer, jsonOf } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("Video previews"));

const jpeg = "data:image/jpeg;base64,/9j/2Q==";

const preview = {
  width: 720,
  height: 1280,
  duration: 10,
  fps: 24,
  poster: jpeg,
  frames: Array.from({ length: 16 }, () => jpeg),
};

it.live(
  "the same file keeps its preview across restarts, but a rewrite rejects even a late save",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Clip" });
      const file = "clip.mp4";
      const path = `${item.dir}/${file}`;
      yield* ws.writeText(path, "original");
      const key = { id: item.id, file, ...(yield* ws.stat(path)) };
      const query = `/api/item/preview?id=clip&file=clip.mp4&mtime=${key.mtime}&size=${key.size}`;
      const first = yield* boardServer();
      const save = first.sendJson("POST", "/api/item/preview", { ...key, preview });
      expect((yield* save).status).toBe(200);

      const opened = yield* Layer.build(Workspace.layer(ws.root));
      const restarted = yield* boardServer().pipe(Effect.provideContext(opened));
      expect(yield* jsonOf(yield* restarted.send(query))).toEqual(preview);

      yield* ws.writeText(path, "different video");
      expect(yield* jsonOf(yield* restarted.send(query))).toBeNull();
      const next = yield* ws.stat(path);
      const updated = `/api/item/preview?id=clip&file=clip.mp4&mtime=${next.mtime}&size=${next.size}`;
      expect(yield* jsonOf(yield* restarted.send(updated))).toBeNull();
      const replacement = { ...preview, fps: 60 };
      yield* restarted.sendJson("POST", "/api/item/preview", {
        ...key,
        ...next,
        preview: replacement,
      });
      expect(yield* jsonOf(yield* save)).toEqual({ saved: false });
      expect(yield* jsonOf(yield* restarted.send(updated))).toEqual(replacement);
    }),
);

it.live("only a listed video can have a preview, and a broken preview cannot block playback", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Clip" });
    const file = "clip.mp4";
    const path = `${item.dir}/${file}`;
    yield* ws.writeText(path, "video");
    const key = { id: item.id, file, ...(yield* ws.stat(path)) };
    const { send, sendJson } = yield* boardServer();

    const put = (name: string, poster: string) =>
      sendJson("POST", "/api/item/preview", {
        ...key,
        file: name,
        preview: { ...preview, poster },
      });

    expect((yield* put("../other.mp4", jpeg)).status).toBe(404);
    expect((yield* put(file, "https://outside.invalid/preview.jpg")).status).toBe(400);
    yield* put(file, jpeg);
    const [saved] = yield* ws.list(".cutfac/previews");

    if (!saved) throw new Error("Missing persisted preview");
    yield* ws.writeText(`.cutfac/previews/${saved.name}`, "{partial");
    expect(
      yield* jsonOf(
        yield* send(`/api/item/preview?id=clip&file=clip.mp4&mtime=${key.mtime}&size=${key.size}`),
      ),
    ).toBeNull();
    expect((yield* send(`/files/${path}`)).status).toBe(200);
  }),
);
