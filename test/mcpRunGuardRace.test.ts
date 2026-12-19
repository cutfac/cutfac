// @effect-diagnostics strictEffectProvide:off
import { describe, expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { Effect, Layer, Option, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import { type Composition, defineVideo } from "../src/core/composition.ts";
import { liveComposition, saveCommand, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit, resolveEdit, resolveEditWithCanvas } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { addFeedback, createItem, getItem } from "../src/core/items.ts";
import { STYLE_CHECK_FILE, styleCheckFolder } from "../src/core/styleCheckSchema.ts";
import { checkStyleFrames } from "../src/core/styleCheckStore.ts";
import { applyVariantMerge, previewVariantMerge } from "../src/core/variantApply.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";
import { ComposeMemory } from "../src/mcp/composeMemory.ts";
import { EditsToolkit, editsHandlers } from "../src/mcp/edits.ts";
import { McpRun } from "../src/mcp/runGuard.ts";
import { testEffect } from "./effect.ts";
import {
  WORKING,
  boardRun,
  changeFeedback,
  claimingGuard,
  film,
  framedPlan,
  lockOf,
  smallFilm,
  volume,
} from "./mcpGuardSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("run guard race"), fakeAgents));

describe("MCP run guard race", () => {
  it.live(
    "a guard that turns false after the lock is taken refuses the compose write under it",
    () =>
      Effect.gen(function* () {
        const item = yield* createItem({ title: "Claimed mid-save" });
        const { feedback } = yield* addFeedback(item.id, { body: "Manual edit" });

        yield* saveFilm(item, defineVideo({ ...film, version: 1 }), undefined);

        const before = yield* liveComposition(item);

        if (Option.isNone(before)) throw new Error("The initial film was not saved");

        const seen = { locked: false };

        const error = yield* Effect.flip(
          saveCommand(
            item.id,
            volume(feedback.id),
            before.value.revision,
            "agent",
            undefined,
            claimingGuard(item.id, feedback.id, seen),
          ),
        );

        expect(seen.locked).toBe(true);
        expect(error.message).toContain(WORKING);
        expect(Option.getOrThrow(yield* liveComposition(yield* getItem(item.id))).revision).toBe(
          before.value.revision,
        );
      }),
    30_000,
  );

  it.live(
    "resolve_feedback refuses a board claim made while its composition lock is held",
    () =>
      Effect.gen(function* () {
        const item = yield* createItem({ title: "Resolve race" });
        const { feedback } = yield* addFeedback(item.id, { body: "Manual edit" });
        const seen = { locked: false };
        let checks = 0;

        const guard = Effect.gen(function* () {
          checks += 1;

          if (checks > 1) yield* claimingGuard(item.id, feedback.id, seen);
        });

        const error = yield* Effect.flip(
          resolveEditWithCanvas(
            item.id,
            feedback.id,
            "Done",
            undefined,
            undefined,
            undefined,
            guard,
          ),
        );

        expect(seen.locked).toBe(true);
        expect(error.message).toContain(WORKING);

        const after = (yield* getItem(item.id)).doc.feedback.find(
          (entry) => entry.id === feedback.id,
        );

        expect(after?.status).toBe("open");
        expect(after?.resolvedAt).toBeUndefined();
      }),
    30_000,
  );

  it.live(
    "save_variant refuses a board claim made while its composition lock is held",
    () =>
      Effect.gen(function* () {
        const item = yield* createItem({ title: "Variant race" });
        const { feedback } = yield* addFeedback(item.id, { body: "Manual edit" });

        yield* saveFilm(item, defineVideo({ ...film, version: 1 }), undefined);

        const live = yield* liveComposition(item);

        if (Option.isNone(live)) throw new Error("The initial film was not saved");

        const seen = { locked: false };

        const error = yield* Effect.flip(
          saveVariant(
            item.id,
            feedback.id,
            "take",
            undefined,
            live.value.revision,
            claimingGuard(item.id, feedback.id, seen),
          ),
        );

        expect(seen.locked).toBe(true);
        expect(error.message).toContain(WORKING);

        const after = (yield* getItem(item.id)).doc.feedback.find(
          (entry) => entry.id === feedback.id,
        );

        expect(after?.variants).toBeUndefined();
      }),
    30_000,
  );

  it.live(
    "check_style_frames refuses a board claim made while its composition lock is held",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* createItem({ title: "Style frames race" });

        const { feedback } = yield* requestEdit(item.id, {
          body: "Produce it",
          creative: { kind: "produce", plan: framedPlan },
        });

        yield* saveFilm(item, defineVideo({ ...film, version: 1 }), undefined);

        const check = `${item.dir}/${styleCheckFolder(feedback.id)}/${STYLE_CHECK_FILE}`;
        const seen = { locked: false };

        const error = yield* Effect.flip(
          checkStyleFrames(item.id, feedback.id, {}, claimingGuard(item.id, feedback.id, seen)),
        );

        expect(seen.locked).toBe(true);
        expect(error.message).toContain(WORKING);
        expect(yield* ws.exists(check)).toBe(false);
      }),
    30_000,
  );

  it.live(
    "the board merge apply refuses a board claim made while its composition lock is held",
    () =>
      Effect.gen(function* () {
        const item = yield* createItem({ title: "Variant part race" });
        const base = smallFilm("base");

        yield* saveFilm(item, base, undefined);

        const requested = yield* requestEdit(item.id, {
          media: base.output,
          timecode: 1,
          end: 2,
          variants: 2,
          body: "Change the second scene title",
        });

        const feedbackId = requested.feedback.id;

        const saveLive = (next: Composition) =>
          Effect.gen(function* () {
            const currentItem = yield* getItem(item.id);
            const current = yield* liveComposition(currentItem);

            return yield* saveFilm(
              currentItem,
              next,
              Option.getOrUndefined(Option.map(current, (doc) => doc.revision)),
            );
          });

        const variantRevision = yield* saveLive(smallFilm("variant"));

        const { variant } = yield* saveVariant(
          item.id,
          feedbackId,
          "Variant",
          base.output,
          variantRevision,
        );

        yield* resolveEdit(item.id, feedbackId, "One take");
        const manualRevision = yield* saveLive(smallFilm("base", "manual"));
        const preview = yield* previewVariantMerge(item.id, feedbackId, variant.id);

        if (preview.status !== "ready") throw new Error(preview.message);
        const seen = { locked: false };

        const error = yield* Effect.flip(
          applyVariantMerge(
            item.id,
            feedbackId,
            variant.id,
            { revision: preview.revision },
            claimingGuard(item.id, feedbackId, seen),
          ),
        );

        expect(seen.locked).toBe(true);
        expect(error.message).toContain(WORKING);
        expect(Option.getOrThrow(yield* liveComposition(yield* getItem(item.id))).revision).toBe(
          manualRevision,
        );
        expect(
          (yield* getItem(item.id)).doc.feedback.find((entry) => entry.id === feedbackId)?.decision,
        ).toBeUndefined();
      }),
    30_000,
  );

  it.live(
    "the board merge apply refuses a claim under its lock even when nothing would be taken",
    () =>
      Effect.gen(function* () {
        const item = yield* createItem({ title: "Variant no-op race" });
        const base = smallFilm("base");

        yield* saveFilm(item, base, undefined);

        const requested = yield* requestEdit(item.id, {
          media: base.output,
          timecode: 1,
          end: 2,
          variants: 2,
          body: "Change the second scene title",
        });

        const feedbackId = requested.feedback.id;
        const currentItem = yield* getItem(item.id);
        const current = yield* liveComposition(currentItem);

        const variantRevision = yield* saveFilm(
          currentItem,
          smallFilm("base", "variant first"),
          Option.getOrUndefined(Option.map(current, (doc) => doc.revision)),
        );

        const { variant } = yield* saveVariant(
          item.id,
          feedbackId,
          "Variant",
          base.output,
          variantRevision,
        );

        yield* resolveEdit(item.id, feedbackId, "One take");
        const preview = yield* previewVariantMerge(item.id, feedbackId, variant.id);

        if (preview.status !== "ready") throw new Error(preview.message);

        expect(preview.taken).toBe(0);
        const seen = { locked: false };

        const error = yield* Effect.flip(
          applyVariantMerge(
            item.id,
            feedbackId,
            variant.id,
            { revision: preview.revision },
            claimingGuard(item.id, feedbackId, seen),
          ),
        );

        expect(seen.locked).toBe(true);
        expect(error.message).toContain(WORKING);
      }),
    30_000,
  );

  it.live(
    "the resolve_feedback handler passes its guard into the locked write",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* createItem({ title: "Handler race" });
        const { feedback } = yield* addFeedback(item.id, { body: "Manual edit" });
        let injected = false;

        const wrapped: WorkspaceService = {
          ...ws,
          claimFolder: (rel) =>
            Effect.gen(function* () {
              const claimed = yield* ws.claimFolder(rel);

              if (claimed && !injected && rel === lockOf(item.id)) {
                injected = true;
                yield* changeFeedback(item.id, feedback.id, (entry) => ({
                  ...entry,
                  run: boardRun("run-claimed"),
                })).pipe(Effect.provideService(Workspace, ws), Effect.orDie);
              }

              return claimed;
            }),
        };

        const handlers = yield* EditsToolkit.pipe(
          Effect.provide(
            editsHandlers.pipe(
              Layer.provide(
                Layer.mergeAll(
                  BunServices.layer,
                  FetchHttpClient.layer,
                  Layer.succeed(Workspace, wrapped),
                  McpRun.layer(Option.none()),
                  ComposeMemory.layer,
                ),
              ),
            ),
          ),
        );

        const failure = yield* Effect.flip(
          handlers
            .handle("resolve_feedback", {
              item: item.id,
              feedbackId: feedback.id,
              resolution: "Done",
            })
            .pipe(Effect.flatMap(Stream.runDrain)),
        );

        expect(injected).toBe(true);
        expect(failure).toMatchObject({ message: expect.stringContaining(WORKING) });

        const after = (yield* getItem(item.id)).doc.feedback.find(
          (entry) => entry.id === feedback.id,
        );

        expect(after?.status).toBe("open");
      }),
    30_000,
  );
});
