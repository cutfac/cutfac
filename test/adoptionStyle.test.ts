import { expect } from "bun:test";

import { Effect, Layer, Option, Schema } from "effect";

import type { Composition, Scene } from "../src/core/composition.ts";
import { liveComposition, saveFilm, saveProduction } from "../src/core/compositionStore.ts";
import { acceptEdit } from "../src/core/editAccept.ts";
import { createItem } from "../src/core/items.ts";
import { checkStyleFrames, styleCheckNeeded } from "../src/core/styleCheckStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { artSrc, filmOf, frameOf, scene, shotOf } from "./adoptionFixtures.ts";
import { testEffect } from "./effect.ts";
import { mcpServer } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("adoption-style"), fakeAgents));

it.live(
  "saving an adoption applies artwork only to adopted shots and leaves other scenes as they are",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Adopt artwork" });
      const base = filmOf([scene("s1", 30), scene("s2", 30, "#111111")]);
      const revision = yield* saveFilm(item, base, undefined);
      const content = "adopted artwork";
      const scratch = `${item.dir}/artwork-scratch.png`;

      yield* ws.writeText(scratch, content);
      const digest = yield* ws.digest(scratch);
      const realSrc = `history/compositions/assets/${digest}.png`;

      yield* ws.writeText(`${item.dir}/${realSrc}`, content);
      yield* ws.remove(scratch);

      const plan = {
        title: "Cuts",
        why: "Change",
        shots: [
          { ...shotOf("s1", 1), frame: frameOf("#101943", realSrc) },
          { ...shotOf("s2", 1), frame: frameOf("#202020", artSrc("f")) },
        ],
      };

      const accepted = yield* acceptEdit(item.id, {
        body: "Apply cut",
        creative: { kind: "produce", plan, adopt: { shots: ["s1"], revision } },
      });

      const live = Option.getOrThrow(yield* liveComposition(item));

      const changed = {
        ...base,
        scenes: [{ ...base.scenes[0]!, background: "#abcdef" }, base.scenes[1]!],
      };

      const resized = yield* saveProduction(item.id, changed, live.revision, accepted.feedback.id);

      expect(resized).toEqual([]);

      const after = Option.getOrThrow(yield* liveComposition(item)).film;
      const artwork = after.scenes[0]!.layers[0];

      expect(after.scenes[0]!.background).toBe("#101943");
      expect(after.scenes[0]!.layers).toHaveLength(1);
      expect(artwork).toMatchObject({ kind: "image", id: "art", src: realSrc });
      expect(after.scenes[1]).toEqual(base.scenes[1]);
    }),
);

it.live("an adoption's style frame gate checks only the adopted cuts", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Adopt gate" });
    const revision = yield* saveFilm(item, filmOf([scene("s1", 30), scene("s2", 30)]), undefined);

    const plan = {
      title: "Cuts",
      why: "Change",
      shots: [shotOf("s1", 1), { ...shotOf("s2", 1), frame: frameOf("#101943", artSrc("e")) }],
    };

    const accepted = yield* acceptEdit(item.id, {
      body: "Apply cut",
      creative: { kind: "produce", plan, adopt: { shots: ["s1"], revision } },
    });

    expect(Option.isNone(yield* styleCheckNeeded(item.id, accepted.feedback.id))).toBe(true);
  }),
);

it.live("a production with an adoption asks for a style check only for its adopted cuts", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Render adoption" });
    const base = filmOf([scene("s1", 30), scene("s2", 30)]);
    const revision = yield* saveFilm(item, base, undefined);

    const plan = {
      title: "Cuts",
      why: "Change",
      shots: [shotOf("s1", 1), { ...shotOf("s2", 1), frame: frameOf("#101943", artSrc("e")) }],
    };

    const accepted = yield* acceptEdit(item.id, {
      body: "Apply cut",
      creative: { kind: "produce", plan, adopt: { shots: ["s1"], revision } },
    });

    const server = yield* mcpServer(ws.root);

    const result = yield* server.call(
      "compose",
      { id: item.id, feedbackId: accepted.feedback.id, film: base, revision },
      Schema.Struct({ next: Schema.String }),
    );

    expect(result.next).not.toContain("check_style_frames");
  }),
);

it.live("saving an adoption rewrites artwork only on the adopted piece of a split clip", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Split artwork" });

    const first: Scene = {
      ...scene("s4", 15, "#111111"),
      clip: { id: "s4", from: 0, until: 15 },
    };

    const second: Scene = {
      ...scene("s4-2", 15, "#222222"),
      clip: { id: "s4", from: 15, until: 30 },
    };

    const base = filmOf([first, second]);
    const revision = yield* saveFilm(item, base, undefined);
    const content = "split artwork";
    const scratch = `${item.dir}/split-artwork.png`;

    yield* ws.writeText(scratch, content);
    const digest = yield* ws.digest(scratch);
    const realSrc = `history/compositions/assets/${digest}.png`;

    yield* ws.writeText(`${item.dir}/${realSrc}`, content);
    yield* ws.remove(scratch);

    const plan = {
      title: "Cuts",
      why: "Change",
      shots: [shotOf("s4", 0.5), { ...shotOf("s4-2", 0.5), frame: frameOf("#101943", realSrc) }],
    };

    const accepted = yield* acceptEdit(item.id, {
      body: "Apply cut",
      creative: { kind: "produce", plan, adopt: { shots: ["s4-2"], revision } },
    });

    const composed = {
      ...base,
      scenes: [first, { ...second, background: "#abcdef", layers: [] }],
    };

    const resized = yield* saveProduction(item.id, composed, revision, accepted.feedback.id);

    expect(resized).toEqual([]);

    const after = Option.getOrThrow(yield* liveComposition(item)).film;
    const artwork = after.scenes[1]!.layers[0];

    expect(after.scenes[0]).toEqual(first);
    expect(after.scenes[1]!.background).toBe("#101943");
    expect(artwork).toMatchObject({ kind: "image", id: "art", src: realSrc });

    const checked = yield* checkStyleFrames(item.id, accepted.feedback.id);

    expect(checked.doc.shots.map((shot) => [shot.shot, shot.state])).toEqual([["s4-2", "matches"]]);

    const current = Option.getOrThrow(yield* liveComposition(item));

    const wider: Composition = {
      ...composed,
      scenes: [
        first,
        {
          ...second,
          layers: [{ kind: "image", id: "art", x: 80, y: 45, width: 60, height: 40, src: realSrc }],
        },
      ],
    };

    const nextResized = yield* saveProduction(
      item.id,
      wider,
      current.revision,
      accepted.feedback.id,
    );

    expect(nextResized).toEqual([
      { shot: "s4-2", layer: "art", planned: [40, 40], actual: [60, 40] },
    ]);

    const last = Option.getOrThrow(yield* liveComposition(item)).film;

    expect(last.scenes[0]).toEqual(first);
  }),
);

it.live("a style frame check for an adoption checks only the adopted piece of a split clip", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Split style check" });
    const content = "split style";
    const scratch = `${item.dir}/split-style.png`;

    yield* ws.writeText(scratch, content);
    const digest = yield* ws.digest(scratch);
    const realSrc = `history/compositions/assets/${digest}.png`;

    yield* ws.writeText(`${item.dir}/${realSrc}`, content);
    yield* ws.remove(scratch);

    const first: Scene = {
      ...scene("s4", 15, "#000000"),
      clip: { id: "s4", from: 0, until: 15 },
    };

    const second: Scene = {
      id: "s4-2",
      frames: 15,
      background: "#101943",
      clip: { id: "s4", from: 15, until: 30 },
      layers: [{ kind: "image", id: "art", x: 80, y: 45, width: 40, height: 40, src: realSrc }],
    };

    const base = filmOf([first, second]);
    const revision = yield* saveFilm(item, base, undefined);

    const plan = {
      title: "Cuts",
      why: "Change",
      shots: [shotOf("s4", 0.5), { ...shotOf("s4-2", 0.5), frame: frameOf("#101943", realSrc) }],
    };

    const accepted = yield* acceptEdit(item.id, {
      body: "Apply cut",
      creative: { kind: "produce", plan, adopt: { shots: ["s4-2"], revision } },
    });

    const checked = yield* checkStyleFrames(item.id, accepted.feedback.id, {
      frames: [{ shot: "s4-2", frame: 14 }],
    });

    expect(checked.doc.shots.map((shot) => [shot.shot, shot.state, shot.frame])).toEqual([
      ["s4-2", "matches", 14],
    ]);
  }),
);
