import { expect, test } from "bun:test";

import { Effect, Layer, Schema } from "effect";

import { LiveComposition } from "../src/core/composition.ts";
import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { fileKey } from "../src/core/fileName.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { readPlanning } from "../src/core/planningStore.ts";
import { runChecked } from "../src/core/process.ts";
import type { Concept, FilmStill, StoryboardEdit } from "../src/core/storyboard.ts";
import type { FrameProposal, StyleFrame } from "../src/core/styleFrame.ts";
import { checkBoard } from "../src/core/styleFrameStore.ts";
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

const paint = Effect.fnUntraced(function* (working: string) {
  const ws = yield* Workspace;

  yield* ws.mkdir(working.slice(0, working.lastIndexOf("/")));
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
});

const paintAndProduce = Effect.fnUntraced(function* (retry = false) {
  const ws = yield* Workspace;
  const { item, feedbackId, plan, folder } = yield* board();
  const { id, dir } = item;
  const src = folder + "/paint.png";
  const working = dir + "/" + src;
  yield* paint(working);
  const hash = yield* ws.digest(working);
  const server = yield* mcpServer(ws.root);

  const answer = {
    item: id,
    feedbackId,
    resolution: "Warm paint",
    planning: { frames: [frame(src)] },
  };

  yield* server.call("resolve_feedback", answer, ok);

  if (retry) yield* server.call("resolve_feedback", answer, ok);

  const book = yield* readPlanning(item);
  const chosen = book.versions.at(-1)!;

  if (chosen.value.kind !== "board") throw new Error("Missing board");
  const painted = chosen.value.plan;
  yield* ws.remove(working);

  const production = yield* requestEdit(id, {
    body: "Produce",
    creative: { kind: "produce", parent: feedbackId, base: chosen.id, plan: painted },
  });

  return { item, plan, book, server, painted, chosen, hash, production, feedbackId };
});

live(
  "approved artwork survives deleting the working image and becomes an editable layer only on its own shot",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;

      const { item, plan, book, server, painted, chosen, hash, production, feedbackId } =
        yield* paintAndProduce(true);

      const { id, dir } = item;

      expect(book.versions).toHaveLength(2);
      expect(painted.shots[0]).toEqual(plan.shots[0]);
      expect(painted.shots[1]?.id).toBe(plan.shots[1]?.id);
      expect((yield* getItem(id)).media).toHaveLength(0);
      expect(yield* ws.exists(dir + "/composition.json")).toBe(false);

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

live("artwork lands on every split piece of a shot and on renamed pieces", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { item, server, painted, hash, production } = yield* paintAndProduce();
    const { id, dir } = item;

    const shotId = painted.shots[1]!.id!;

    const plain = {
      id: painted.shots[0]!.id!,
      frames: 60,
      background: "#ffffff",
      layers: [],
    };

    const left = { id: shotId, frames: 30, background: "#ffffff", layers: [] };

    const right = {
      id: shotId + "-2",
      frames: 30,
      clip: { id: shotId, from: 30, until: 60 },
      background: "#ffffff",
      layers: [],
    };

    const film = {
      version: 1,
      output: "Harbor.mp4",
      width: 180,
      height: 320,
      fps: { num: 30, den: 1 },
      scenes: [plain, left, right],
    };

    const save = { id, feedbackId: production.feedback.id, film };
    const split = yield* server.call("compose", save, doc);
    const pieces = split.composition.film.scenes.slice(1);
    const added = pieces[0]!.layers[0];

    expect(pieces.map((s) => [s.id, s.background])).toEqual([
      [shotId, "#162031"],
      [shotId + "-2", "#162031"],
    ]);
    expect(pieces[1]!.layers).toEqual(pieces[0]!.layers);

    if (added?.kind !== "image") throw new Error("No approved image");
    expect(added).toMatchObject({ id: "hull", x: 80, y: 170, width: 90, height: 60 });
    expect(yield* ws.digest(dir + "/" + added.src)).toBe(hash);

    const renamed = {
      id: "boat-piece",
      frames: 60,
      clip: { id: shotId, from: 0, until: 60 },
      background: "#ffffff",
      layers: [],
    };

    const alone = yield* server.call(
      "compose",
      {
        ...save,
        revision: split.composition.revision,
        film: { ...film, scenes: [plain, renamed] },
      },
      doc,
    );

    const piece = alone.composition.film.scenes[1]!;

    expect(piece.id).toBe("boat-piece");
    expect(piece.background).toBe("#162031");
    expect(piece.layers).toEqual(pieces[0]!.layers);

    const resizedPiece = {
      ...piece,
      id: shotId + "-2",
      frames: 30,
      clip: { id: shotId, from: 30, until: 60 },
      layers: [{ ...added, width: 126 }],
    };

    const resized = yield* server.call(
      "compose",
      {
        ...save,
        revision: alone.composition.revision,
        film: { ...film, scenes: [plain, left, resizedPiece] },
      },
      doc,
    );

    expect(resized.resizedArtwork).toEqual([
      { shot: shotId, layer: "hull", planned: [90, 60], actual: [126, 60] },
    ]);

    const rejected = yield* Effect.flip(
      server.call(
        "compose",
        {
          ...save,
          revision: resized.composition.revision,
          film: {
            ...film,
            scenes: [
              plain,
              left,
              { ...resizedPiece, layers: [{ ...added, src: "references/other.png" }] },
            ],
          },
        },
        doc,
      ),
    );

    expect(rejected.message).toContain("Use the approved image layers in order");
    expect(rejected.message).toContain(shotId);
  }),
);

live("an identical retry restores a damaged pinned image", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { item, feedbackId, folder } = yield* board();
    const working = item.dir + "/" + folder + "/paint.png";

    yield* paint(working);
    const hash = yield* ws.digest(working);
    const pinned = `${item.dir}/history/compositions/assets/${hash}.png`;

    const resolve = resolveEdit(item.id, feedbackId, "Warm paint", undefined, {
      frames: [frame(folder + "/paint.png")],
    });

    yield* resolve;
    yield* ws.writeText(pinned, "damaged");
    yield* resolve;

    expect(yield* ws.digest(pinned)).toBe(hash);
    expect((yield* readPlanning(item)).versions).toHaveLength(2);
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

    const opening: StyleFrame = {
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
          frame: opening,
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

    const { plan: after } = yield* checkBoard(item, "req-1", edit, [proposal]);

    expect(after.shots[0]).toEqual(plan.shots[0]);
    expect(after.shots[1]).toMatchObject({
      id: "b",
      visual: "New boat",
      frame: { background: "#223344" },
    });
    expect(Object.hasOwn(after.shots[1]!, "still")).toBe(false);
  }),
);
