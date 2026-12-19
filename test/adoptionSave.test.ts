import { expect } from "bun:test";

import { Effect, Option } from "effect";

import type { Scene } from "../src/core/composition.ts";
import {
  liveComposition,
  saveCommand,
  saveFilm,
  savePatch,
  saveProduction,
} from "../src/core/compositionStore.ts";
import { acceptEdit } from "../src/core/editAccept.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { writePlanning } from "../src/core/planningStore.ts";
import { filmOf, frameOf, artSrc, scene, shotOf } from "./adoptionFixtures.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("adoption-save"));

it.live(
  "accepting an adoption refuses a stale revision or blocked cut and keeps the adoption",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Accept adoption" });
      const s1 = scene("s1", 30);
      const s4a: Scene = { ...scene("s4", 15), clip: { id: "s4", from: 0, until: 15 } };
      const mid = scene("mid", 15);
      const s4b: Scene = { ...scene("s4-2", 15), clip: { id: "s4", from: 15, until: 30 } };
      const revision = yield* saveFilm(item, filmOf([s1, s4a, mid, s4b]), undefined);

      const plan = {
        title: "Cuts",
        why: "Change",
        shots: [shotOf("s1", 1), shotOf("s2", 1), shotOf("s4", 1)],
      };

      const stale = yield* Effect.flip(
        acceptEdit(item.id, {
          body: "Apply cuts",
          creative: { kind: "produce", plan, adopt: { shots: ["s1"], revision: "old-revision" } },
        }),
      );

      expect(stale._tag).toBe("Conflict");
      expect(stale.message).toBe("The video changed since you checked. Check the cuts again.");

      const blocked = yield* Effect.flip(
        acceptEdit(item.id, {
          body: "Apply cuts",
          creative: { kind: "produce", plan, adopt: { shots: ["s2", "s4"], revision } },
        }),
      );

      expect(blocked._tag).toBe("InvalidRequest");
      expect(blocked.message).toBe(
        "Pick these cuts again: cut 2 (s2, not in the film), cut 3 (s4, in pieces).",
      );
      expect((yield* getItem(item.id)).doc.feedback).toHaveLength(0);

      const accepted = yield* acceptEdit(item.id, {
        body: "Apply cuts",
        creative: { kind: "produce", plan, adopt: { shots: ["s1"], revision } },
      });

      expect(accepted.feedback.creative?.adopt).toEqual({ shots: ["s1"], revision });
    }),
);

it.live(
  "saving a production with an adoption refuses changes to kept scenes or the music and accepts changes to the adopted cuts",
  () =>
    Effect.gen(function* () {
      const item = yield* createItem({ title: "Apply adoption" });

      const base = filmOf([
        scene("s1", 30),
        scene("s2", 30, "#111111"),
        scene("s3", 30, "#222222"),
      ]);

      const revision = yield* saveFilm(item, base, undefined);

      const plan = {
        title: "Cuts",
        why: "Change",
        shots: [shotOf("s1", 1.5), shotOf("s2", 1), shotOf("s3", 1)],
      };

      const accepted = yield* acceptEdit(item.id, {
        body: "Apply cuts",
        creative: { kind: "produce", plan, adopt: { shots: ["s1"], revision } },
      });

      const live = Option.getOrThrow(yield* liveComposition(item));
      const id = accepted.feedback.id;

      const message =
        "This request applies only cuts s1. Keep scenes s2–s3 and the music exactly as they are.";

      const keptScene = yield* Effect.flip(
        saveProduction(
          item.id,
          {
            ...base,
            scenes: [
              base.scenes[0]!,
              { ...base.scenes[1]!, background: "#123456" },
              base.scenes[2]!,
            ],
          },
          live.revision,
          id,
        ),
      );

      expect(keptScene._tag).toBe("InvalidRequest");
      expect(keptScene.message).toBe(message);

      const changedMusic = yield* Effect.flip(
        saveProduction(item.id, { ...base, music: { src: "music.mp3" } }, live.revision, id),
      );

      expect(changedMusic._tag).toBe("InvalidRequest");
      expect(changedMusic.message).toBe(message);

      const changed = {
        ...base,
        scenes: [
          { ...base.scenes[0]!, frames: 45, background: "#abcdef" },
          base.scenes[1]!,
          base.scenes[2]!,
        ],
      };

      const resized = yield* saveProduction(item.id, changed, live.revision, id);

      expect(resized).toEqual([]);

      const after = Option.getOrThrow(yield* liveComposition(item)).film;

      expect(after.scenes[0]).toMatchObject({ id: "s1", frames: 45, background: "#abcdef" });
      expect(after.scenes.slice(1)).toEqual(base.scenes.slice(1));
    }),
);

it.live("preparePlanning checks artwork only for adopted cuts", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Base artwork" });
    const base = filmOf([scene("s1", 30), scene("s2", 30)]);
    const revision = yield* saveFilm(item, base, undefined);
    const seeded = yield* addFeedback(item.id, { body: "Sketch" });

    const plan = {
      title: "Cuts",
      why: "Change",
      shots: [shotOf("s1", 1), { ...shotOf("s2", 1), frame: frameOf("#101943", artSrc("f")) }],
    };

    yield* writePlanning(item, {
      version: 1,
      created: item.doc.created ?? "",
      versions: [
        {
          id: "base-1",
          feedbackId: seeded.feedback.id,
          index: 0,
          at: "2026-01-01T00:00:00.000Z",
          manual: true,
          value: { kind: "board", plan: { title: "Cuts", why: "Change", shots: plan.shots } },
        },
      ],
      drafts: [],
      current: "base-1",
    });

    const accepted = yield* acceptEdit(item.id, {
      body: "Apply cut",
      creative: {
        kind: "produce",
        base: "base-1",
        parent: seeded.feedback.id,
        plan,
        adopt: { shots: ["s1"], revision },
      },
    });

    expect(accepted.feedback.creative?.adopt).toEqual({ shots: ["s1"], revision });
  }),
);

it.live("an intermediate patch cannot change a non-adopted scene during an adoption", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Patch adoption" });
    const base = filmOf([scene("s1", 30), scene("s2", 30, "#000000")]);
    const revision = yield* saveFilm(item, base, undefined);

    const plan = {
      title: "Cuts",
      why: "Change",
      shots: [shotOf("s1", 1), shotOf("s2", 1)],
    };

    const accepted = yield* acceptEdit(item.id, {
      body: "Apply cut",
      creative: { kind: "produce", plan, adopt: { shots: ["s1"], revision } },
    });

    const message = `This request applies only cuts s1. Compose the whole film with film and feedbackId ${accepted.feedback.id} instead of a patch or command.`;

    const patch = yield* Effect.flip(
      savePatch(
        item.id,
        {
          range: { from: 30, until: 60 },
          scenes: [{ ...base.scenes[1]!, background: "#123456" }],
        },
        revision,
      ),
    );

    expect(patch._tag).toBe("InvalidRequest");
    expect(patch.message).toBe(message);

    const command = yield* Effect.flip(
      saveCommand(
        item.id,
        { kind: "speed", rate: 2, range: { from: 30, until: 60 } },
        revision,
        "agent",
      ),
    );

    expect(command._tag).toBe("InvalidRequest");
    expect(command.message).toBe(message);

    const live = Option.getOrThrow(yield* liveComposition(item)).film;

    expect(live).toEqual(base);
  }),
);

it.live("saving an adoption after another revision changed the film is refused", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Stale adoption" });
    const base = filmOf([scene("s1", 30), scene("s2", 30)]);
    const revision = yield* saveFilm(item, base, undefined);

    const plan = {
      title: "Cuts",
      why: "Change",
      shots: [shotOf("s1", 1), shotOf("s2", 1)],
    };

    const accepted = yield* acceptEdit(item.id, {
      body: "Apply cut",
      creative: { kind: "produce", plan, adopt: { shots: ["s1"], revision } },
    });

    const edited = {
      ...base,
      scenes: [base.scenes[0]!, { ...base.scenes[1]!, background: "#333333" }],
    };

    const editedRevision = yield* saveFilm(item, edited, revision, { cause: "edit" });

    const refused = yield* Effect.flip(
      saveProduction(item.id, edited, editedRevision, accepted.feedback.id),
    );

    expect(refused._tag).toBe("Conflict");
    expect(refused.message).toBe("The video changed since you checked. Check the cuts again.");
  }),
);

it.live("saving an adoption again rechecks blocked cuts", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Blocked recheck" });
    const base = filmOf([scene("s1", 30), scene("s2", 30)]);
    const revision = yield* saveFilm(item, base, undefined);
    const plan = { title: "Cuts", why: "Change", shots: [shotOf("s1", 1)] };

    const accepted = yield* acceptEdit(item.id, {
      body: "Apply cut",
      creative: { kind: "produce", plan, adopt: { shots: ["s1"], revision } },
    });

    const composed = {
      ...base,
      scenes: [{ ...base.scenes[0]!, clip: { id: "s2", from: 0, until: 30 } }, base.scenes[1]!],
    };

    yield* saveProduction(item.id, composed, revision, accepted.feedback.id);
    const current = Option.getOrThrow(yield* liveComposition(item));

    const refused = yield* Effect.flip(
      saveProduction(item.id, composed, current.revision, accepted.feedback.id),
    );

    expect(refused._tag).toBe("InvalidRequest");
    expect(refused.message).toBe("Pick these cuts again: cut 1 (s1, in pieces).");
  }),
);
