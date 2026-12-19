import { expect } from "bun:test";

import { Effect } from "effect";

import { previewAdoption } from "../src/core/adoption.ts";
import type { Scene } from "../src/core/composition.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { acceptEdit } from "../src/core/editAccept.ts";
import { createItem } from "../src/core/items.ts";
import { writePlanning } from "../src/core/planningStore.ts";
import { sceneDigest } from "../src/core/sceneDigest.ts";
import { Workspace } from "../src/core/workspace.ts";
import { filmOf, outline, scene, shotOf, stillOf, versionOf } from "./adoptionFixtures.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("adoption-preview"));

it.live("preview reports cuts, shift, moved scenes, touched cuts, blocked cuts and sound", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Adopt" });
    const s1 = scene("s1", 30);
    const s2 = scene("s2", 60, "#111111");
    const s3 = scene("s3", 30, "#222222");
    const s4a: Scene = { ...scene("s4", 15), clip: { id: "s4", from: 0, until: 15 } };
    const mid = scene("mid", 15, "#333333");
    const s4b: Scene = { ...scene("s4-2", 15), clip: { id: "s4", from: 15, until: 30 } };
    const revision = yield* saveFilm(item, filmOf([s1, s2, s3, s4a, mid, s4b]), undefined);
    const s1Digest = yield* sceneDigest(s1);

    const parent = versionOf("v0", [
      shotOf("s1", 1.5, stillOf("s1", "c".repeat(64))),
      shotOf("s2", 1, stillOf("s2", "b".repeat(64))),
      shotOf("s3", 1),
      shotOf("s4", 1),
      shotOf("s5", 1),
    ]);

    const base = versionOf(
      "v1",
      [
        shotOf("s1", 1.5, stillOf("s1", s1Digest)),
        shotOf("s2", 1),
        shotOf("s3", 1),
        shotOf("s4", 1),
        shotOf("s5", 1),
      ],
      { parent: "v0" },
    );

    yield* writePlanning(item, {
      version: 1,
      created: item.doc.created ?? "",
      versions: [parent, base],
      drafts: [],
      current: "v1",
    });

    const preview = yield* previewAdoption(item.id, {
      base: "v1",
      shots: ["s1", "s2", "s4", "s5"],
    });

    expect(preview.revision).toBe(revision);
    expect(preview.cuts).toEqual([
      { shot: "s1", number: 1, scene: 1, start: 0, end: 1, seconds: 1.5 },
      { shot: "s2", number: 2, scene: 2, start: 1, end: 3, seconds: 1 },
    ]);
    expect(preview.blocked).toEqual([
      { shot: "s4", number: 4, reason: "pieces" },
      { shot: "s5", number: 5, reason: "missing" },
    ]);
    expect(preview.shift).toBeCloseTo(-0.5, 6);
    expect(preview.moved).toEqual([3, 4, 5, 6]);
    expect(preview.touched).toEqual(["s2"]);
    expect(preview.sound).toBe(false);
  }),
);

it.live("preview reports sound from music and refuses a base that lacks the cuts", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Sound" });

    yield* ws.writeText(`${item.dir}/music.mp3`, "music");

    const revision = yield* saveFilm(
      item,
      filmOf([scene("s1", 30)], { src: "music.mp3", volume: 1 }),
      undefined,
    );

    yield* writePlanning(item, {
      version: 1,
      created: item.doc.created ?? "",
      versions: [versionOf("v1", [shotOf("s1", 1)])],
      drafts: [],
      current: "v1",
    });

    const preview = yield* previewAdoption(item.id, { base: "v1", shots: ["s1"] });

    expect(preview.revision).toBe(revision);
    expect(preview.cuts).toEqual([
      { shot: "s1", number: 1, scene: 1, start: 0, end: 1, seconds: 1 },
    ]);
    expect(preview.shift).toBe(0);
    expect(preview.moved).toEqual([]);
    expect(preview.touched).toEqual([]);
    expect(preview.sound).toBe(true);

    const noBase = yield* Effect.flip(previewAdoption(item.id, { base: "nope", shots: ["s1"] }));

    expect(noBase._tag).toBe("InvalidRequest");
    const noShot = yield* Effect.flip(previewAdoption(item.id, { base: "v1", shots: ["zz"] }));

    expect(noShot._tag).toBe("InvalidRequest");
  }),
);

it.live("a pre-split row's cut is blocked as pieces while a post-split row stays adoptable", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Pre-split row" });

    const first: Scene = {
      ...scene("s4", 15, "#111111"),
      clip: { id: "s4", from: 0, until: 15 },
    };

    const second: Scene = {
      ...scene("s4-2", 15, "#222222"),
      clip: { id: "s4", from: 15, until: 30 },
    };

    const revision = yield* saveFilm(item, filmOf([first, second]), undefined);

    const prePlan = {
      title: "Before split",
      why: "Explore",
      shots: [shotOf("s4", 0.5), shotOf("other", 1)],
    };

    yield* writePlanning(item, {
      version: 1,
      created: item.doc.created ?? "",
      versions: [versionOf("v1", prePlan.shots)],
      drafts: [],
      current: "v1",
    });

    const blocked = yield* previewAdoption(item.id, { base: "v1", shots: ["s4"] });

    expect(blocked.cuts).toEqual([]);
    expect(blocked.blocked).toEqual([{ shot: "s4", number: 1, reason: "pieces" }]);

    const refused = yield* Effect.flip(
      acceptEdit(item.id, {
        body: "Apply cut",
        creative: {
          kind: "produce",
          plan: prePlan,
          adopt: { shots: ["s4"], revision },
        },
      }),
    );

    expect(refused._tag).toBe("InvalidRequest");
    expect(refused.message).toBe("Pick these cuts again: cut 1 (s4, in pieces).");

    const postPlan = {
      title: "After split",
      why: "Explore",
      shots: [shotOf("s4", 0.5), shotOf("s4-2", 0.5)],
    };

    const adopted = yield* previewAdoption(item.id, {
      base: "v1",
      shots: ["s4-2"],
      plan: postPlan,
    });

    expect(adopted.blocked).toEqual([]);
    expect(adopted.cuts).toEqual([
      { shot: "s4-2", number: 2, scene: 2, start: 0.5, end: 1, seconds: 0.5 },
    ]);
  }),
);

it.live(
  "preview reads the request plan for numbers, seconds and stills and still requires the base version",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Request plan" });
      const s1 = scene("s1", 30);
      const s2 = scene("s2", 30);
      yield* saveFilm(item, filmOf([s1, s2]), undefined);
      const s1Digest = yield* sceneDigest(s1);

      yield* writePlanning(item, {
        version: 1,
        created: item.doc.created ?? "",
        versions: [
          versionOf("v1", [shotOf("s1", 1, stillOf("s1", "b".repeat(64))), shotOf("s2", 1)]),
          {
            id: "outline-1",
            feedbackId: "fb-outline",
            index: 0,
            at: "2026-01-01T00:00:00.000Z",
            manual: true,
            value: { kind: "outline", outline },
          },
        ],
        drafts: [],
        current: "v1",
      });

      const plan = {
        title: "Draft row",
        why: "Explore",
        shots: [shotOf("s2", 2), shotOf("s1", 3, stillOf("s1", s1Digest))],
      };

      const preview = yield* previewAdoption(item.id, { base: "v1", shots: ["s1"], plan });

      expect(preview.cuts).toEqual([
        { shot: "s1", number: 2, scene: 1, start: 0, end: 1, seconds: 3 },
      ]);
      expect(preview.shift).toBe(2);
      expect(preview.moved).toEqual([2]);
      expect(preview.touched).toEqual([]);

      const notBoard = yield* Effect.flip(
        previewAdoption(item.id, { base: "outline-1", shots: ["s1"], plan }),
      );

      expect(notBoard._tag).toBe("InvalidRequest");

      const noBase = yield* Effect.flip(
        previewAdoption(item.id, { base: "missing", shots: ["s1"], plan }),
      );

      expect(noBase._tag).toBe("InvalidRequest");

      const notInPlan = yield* Effect.flip(
        previewAdoption(item.id, {
          base: "v1",
          shots: ["s1", "s2"],
          plan: { ...plan, shots: [shotOf("s1", 1)] },
        }),
      );

      expect(notInPlan._tag).toBe("InvalidRequest");
    }),
);

it.live("preview treats an unchanged 1.33 second cut over 40 frames as no shift", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Frame grid" });
    yield* saveFilm(item, filmOf([scene("s1", 40), scene("s2", 30)]), undefined);

    yield* writePlanning(item, {
      version: 1,
      created: item.doc.created ?? "",
      versions: [versionOf("v1", [shotOf("s1", 1.33), shotOf("s2", 1)])],
      drafts: [],
      current: "v1",
    });

    const preview = yield* previewAdoption(item.id, { base: "v1", shots: ["s1"] });

    expect(preview.shift).toBe(0);
    expect(preview.moved).toEqual([]);
    expect(preview.cuts).toEqual([
      { shot: "s1", number: 1, scene: 1, start: 0, end: 40 / 30, seconds: 1.33 },
    ]);
  }),
);

it.live("preview lists moved non-adopted scenes even when the net shift is zero", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Net zero" });
    yield* saveFilm(
      item,
      filmOf([scene("s1", 30), scene("s2", 30), scene("s3", 60), scene("s4", 30)]),
      undefined,
    );

    yield* writePlanning(item, {
      version: 1,
      created: item.doc.created ?? "",
      versions: [
        versionOf("v1", [shotOf("s1", 2), shotOf("s2", 1), shotOf("s3", 1), shotOf("s4", 1)]),
      ],
      drafts: [],
      current: "v1",
    });

    const preview = yield* previewAdoption(item.id, { base: "v1", shots: ["s1", "s3"] });

    expect(preview.shift).toBe(0);
    expect(preview.moved).toEqual([2]);
  }),
);
