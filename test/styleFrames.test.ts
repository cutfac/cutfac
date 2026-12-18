import { expect, test } from "bun:test";

import { Effect, Layer, Schema } from "effect";

import { LiveComposition } from "../src/core/composition.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { fileKey } from "../src/core/fileName.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { readPlanning } from "../src/core/planningStore.ts";
import { runChecked } from "../src/core/process.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { mcpServer } from "./mcpClient.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("color"), fakeAgents));

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const doc = Schema.Struct({
  composition: LiveComposition,
  resizedArtwork: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        shot: Schema.String,
        layer: Schema.String,
        planned: Schema.Array(Schema.Int),
        actual: Schema.Array(Schema.Int),
      }),
    ),
  ),
});

const ok = Schema.Struct({ ok: Schema.Boolean });

const board = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Harbor" });
  const { feedback } = yield* requestEdit(item.id, { body: "Sketch", creative: { kind: "board" } });
  const shot = { seconds: 2, sketch: "", visual: "Pier", purpose: "Opening", line: "" };
  yield* resolveEdit(item.id, feedback.id, "Ready", undefined, {
    concepts: [{ title: "Harbor", why: "Quiet", shots: [shot, { ...shot, visual: "Boat" }] }],
  });
  const version = (yield* readPlanning(item)).versions[0]!;

  if (version.value.kind !== "board") throw new Error("Expected a board");
  const api = yield* boardServer();

  const { feedbackId } = yield* decodedOf(
    Schema.Struct({ feedbackId: Schema.String }),
    yield* api.sendJson("POST", "/api/item/edit?id=" + item.id, {
      agent: "queue",
      body: "Paint the boat",
      storyboard: {
        parent: feedback.id,
        base: version.id,
        selected: [2],
        styleFrames: true,
        plan: version.value.plan,
      },
    }),
  );

  return { item, feedbackId, plan: version.value.plan, folder: "artwork/" + fileKey(feedbackId) };
});

const frame = (src: string) => ({
  number: 2,
  width: 180,
  height: 320,
  background: "#162031",
  layers: [{ id: "hull", src, x: 80, y: 170, width: 90, height: 60 }],
});

live(
  "approved artwork survives deleting the working image and becomes an editable layer only on its own shot",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, plan, feedbackId, folder } = yield* board();
      const { id, dir } = item;
      const src = folder + "/paint.png";
      const working = dir + "/" + src;
      yield* ws.mkdir(dir + "/" + folder);
      yield* runChecked("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=90x60",
        "-frames:v",
        "1",
        "-update",
        "1",
        yield* ws.abs(working),
      ]);
      const hash = yield* ws.digest(working);
      const server = yield* mcpServer(ws.root);

      const answer = {
        item: id,
        feedbackId,
        resolution: "Warm paint",
        planning: { frames: [frame(src)] },
      };

      yield* server.call("resolve_feedback", answer, ok);
      yield* server.call("resolve_feedback", answer, ok);
      const book = yield* readPlanning(item);
      expect(book.versions).toHaveLength(2);
      const chosen = book.versions.at(-1)!;

      if (chosen.value.kind !== "board") throw new Error("Missing board");
      const painted = chosen.value.plan;
      expect(painted.shots[0]).toEqual(plan.shots[0]);
      expect(painted.shots[1]?.id).toBe(plan.shots[1]?.id);
      expect((yield* getItem(id)).media).toHaveLength(0);
      expect(yield* ws.exists(dir + "/composition.json")).toBe(false);
      yield* ws.remove(working);

      const production = yield* requestEdit(id, {
        body: "Produce",
        creative: { kind: "produce", parent: feedbackId, base: chosen.id, plan: painted },
      });

      const film = {
        version: 1,
        output: "Harbor.mp4",
        width: 180,
        height: 320,
        fps: { num: 30, den: 1 },
        scenes: painted.shots.map((s) => ({
          id: s.id!,
          frames: 60,
          background: "#ffffff",
          layers: [],
        })),
      };

      const save = { id, feedbackId: production.feedback.id, film };
      const { composition } = yield* server.call("compose", save, doc);
      expect(composition.film.scenes[0]!.layers).toHaveLength(0);
      const scene = composition.film.scenes[1]!;
      expect(scene.background).toBe("#162031");
      const layer = scene.layers[0];

      if (layer?.kind !== "image") throw new Error("No editable image");
      expect(layer).toMatchObject({ id: "hull", x: 80, y: 170, width: 90, height: 60 });
      expect(yield* ws.digest(dir + "/" + layer.src)).toBe(hash);
      const motion = { ...scene, layers: [{ ...layer, toX: 120 }] };

      const animated = yield* server.call(
        "compose",
        {
          ...save,
          revision: composition.revision,
          film: { ...film, scenes: [film.scenes[0]!, motion] },
        },
        doc,
      );

      expect(animated.composition.film.scenes[1]?.layers).toEqual(motion.layers);
      expect(animated.resizedArtwork).toBeUndefined();
      const wider = { ...scene, layers: [{ ...layer, width: 126 }] };

      const resized = yield* server.call(
        "compose",
        {
          ...save,
          revision: animated.composition.revision,
          film: { ...film, scenes: [film.scenes[0]!, wider] },
        },
        doc,
      );

      expect(resized.resizedArtwork).toEqual([
        { shot: scene.id, layer: layer.id, planned: [90, 60], actual: [126, 60] },
      ]);

      yield* ws.writeText(dir + "/" + layer.src, "changed after approval");

      const rejected = yield* Effect.flip(
        requestEdit(id, {
          body: "Produce again",
          creative: { kind: "produce", parent: feedbackId, base: chosen.id, plan: painted },
        }),
      );

      expect(rejected._tag).toBe("Conflict");
      expect((yield* getItem(id)).doc.feedback.at(-1)?.id).toBe(production.feedback.id);
    }),
);

it.live(
  "a wrong shot, foreign path or unreadable image cannot replace the sketch or close its request",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, feedbackId, folder } = yield* board();
      const server = yield* mcpServer(ws.root);
      const bad = folder + "/broken.png";
      yield* ws.writeText(item.dir + "/" + bad, "not an image");

      for (const value of [
        { ...frame(bad), number: 1 },
        frame("references/other.png"),
        frame(bad),
      ]) {
        const failure = yield* Effect.flip(
          server.call(
            "resolve_feedback",
            { item: item.id, feedbackId, resolution: "Painted", planning: { frames: [value] } },
            ok,
          ),
        );

        expect(failure.message).toMatch(/shot|artwork|image/i);
      }

      expect((yield* readPlanning(item)).versions).toHaveLength(1);
      expect((yield* getItem(item.id)).doc.feedback.at(-1)?.status).toBe("open");
    }),
);
