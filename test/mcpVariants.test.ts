import { expect } from "bun:test";

import { Effect, Layer, Option, Schema, Stream } from "effect";
import type { Tool } from "effect/ai";
import { FetchHttpClient } from "effect/http";

import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { saveVariant } from "../src/core/editVariants.ts";
import { Conflict, InvalidRequest, StaleRevision } from "../src/core/errors.ts";
import { acquireLock } from "../src/core/fileLock.ts";
import { loadHistory } from "../src/core/historyStore.ts";
import { type IfMatch, NO_REVISION, ownerOf } from "../src/core/itemRevision.ts";
import { type Item, addFeedback, createItem, findFeedback, getItem } from "../src/core/items.ts";
import { PartPreview } from "../src/core/variantMergeSchema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { McpRun } from "../src/mcp/runGuard.ts";
import { VariantsToolkit, variantsHandlers } from "../src/mcp/variants.ts";
import { testEffect } from "./effect.ts";
import { itemFiles } from "./itemFiles.ts";
import { ENDED, WAITING, WORKING, boardRun, changeFeedback, lockOf } from "./mcpGuardSupport.ts";
import { tempWorkspace } from "./support.ts";
import { liveOf, saveLive, smallFilm } from "./variantMergeSupport.ts";

const it = testEffect(
  Layer.mergeAll(tempWorkspace("MCP variants"), FetchHttpClient.layer, McpRun.layer(Option.none())),
);

type Tools = typeof VariantsToolkit.tools;

const call = Effect.fnUntraced(function* <Name extends keyof Tools>(
  name: Name,
  params: Tool.ParametersEncoded<Tools[Name]>,
) {
  const services = yield* Layer.build(variantsHandlers);
  const handlers = yield* VariantsToolkit.pipe(Effect.provideContext(services));
  const response = yield* handlers.handle(name, params).pipe(Effect.flatMap(Stream.runLast));

  return yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
    Option.getOrThrow(response).encodedResult,
  );
});

const preview = Effect.fnUntraced(function* (
  params: Tool.ParametersEncoded<Tools["preview_variant_merge"]>,
) {
  const result = yield* call("preview_variant_merge", params);
  const viewed = yield* Schema.decodeUnknownEffect(PartPreview)(result);

  if (viewed.status !== "ready") return yield* Effect.die(viewed.message);

  return viewed;
});

const openTake = Effect.gen(function* () {
  const { id } = yield* createItem({ title: "Two titles" });
  const base = smallFilm("original");
  const baseRevision = yield* saveLive(id, base);

  const { feedback } = yield* requestEdit(id, {
    body: "Try different titles",
    media: base.output,
    variants: 2,
  });

  const revision = yield* saveLive(id, smallFilm("new ending", "new opening"));
  const { variant } = yield* saveVariant(id, feedback.id, "Both titles", base.output, revision);
  const request = { item: id, feedbackId: feedback.id };

  return {
    request,
    take: { ...request, variantId: variant.id },
    seen: { file: variant.file, revision },
    baseRevision,
  };
});

const resolvedTake = Effect.gen(function* () {
  const saved = yield* openTake;
  const { item, feedbackId } = saved.request;
  const resolved = yield* resolveEdit(item, feedbackId, "One version");
  const ifMatch = { owner: ownerOf(resolved), item: resolved.revision, film: saved.baseRevision };

  return { ...saved, ifMatch };
});

const writes = (
  { take, request, baseRevision }: Effect.Success<typeof resolvedTake>,
  check: { ifMatch?: IfMatch } = {},
) => ({
  pick_variant: call("pick_variant", { ...take, ...check }),
  merge_variant: call("merge_variant", { ...take, revision: baseRevision, ...check }),
  restore_edit: call("restore_edit", { ...request, ...check }),
});

const revisions = (item: Item, film: string) =>
  Effect.map(loadHistory(item), (history) => ({
    item: item.revision,
    film,
    history: history.revision,
  }));

it.live("pick_variant keeps the seen take and restore_edit returns to the saved film", () =>
  Effect.gen(function* () {
    const { request, take, seen, baseRevision, ifMatch } = yield* resolvedTake;
    const { item: id, feedbackId } = request;
    const picked = yield* call("pick_variant", { ...take, ...seen, ifMatch });
    const kept = yield* getItem(id);
    const latest = yield* revisions(kept, seen.revision);

    expect((yield* liveOf(id)).revision).toBe(seen.revision);
    expect(yield* findFeedback(kept, feedbackId)).toMatchObject({
      decision: "approved",
      variants: { picked: "Both titles" },
    });
    expect(picked).toEqual({
      id,
      feedbackId,
      variantId: take.variantId,
      picked: "Both titles",
      revisions: latest,
    });

    const restored = yield* call("restore_edit", {
      ...request,
      ifMatch: { owner: ifMatch.owner, ...latest },
    });

    const after = yield* getItem(id);

    expect((yield* liveOf(id)).revision).toBe(baseRevision);
    expect((yield* findFeedback(after, feedbackId)).decision).toBe("restored");
    expect(restored).toEqual({
      id,
      feedbackId,
      decision: "restored",
      revisions: yield* revisions(after, baseRevision),
    });
  }),
);

it.live(
  "pick_variant refuses a changed file or revision and requires a file for verification",
  () =>
    Effect.gen(function* () {
      const { take, seen, baseRevision } = yield* resolvedTake;
      const before = yield* itemFiles(take.item);

      for (const verified of [
        { ...seen, file: "old-take.mp4" },
        { ...seen, revision: baseRevision },
      ]) {
        const replaced = yield* Effect.flip(call("pick_variant", { ...take, ...verified }));
        expect(replaced).toBeInstanceOf(Conflict);
        expect(replaced.message).toContain("replaced");
      }

      const missing = yield* Effect.flip(
        call("pick_variant", { ...take, revision: seen.revision }),
      );

      expect(missing).toBeInstanceOf(InvalidRequest);
      expect(missing.message).toBe("Pass file alongside revision to verify a seen take.");
      expect(yield* itemFiles(take.item)).toEqual(before);
    }),
);

it.live("merge_variant applies only the previewed range and chosen side of a conflict", () =>
  Effect.gen(function* () {
    const { take, request } = yield* resolvedTake;
    const { item: id, feedbackId } = request;
    const manual = yield* saveLive(id, smallFilm("manual ending"));
    const params = { ...take, range: { from: 30, until: 60 } };
    const initial = yield* preview(params);
    const conflict = initial.items.find((entry) => entry.kind === "conflict");

    if (conflict === undefined) return yield* Effect.die("Expected a choice for the second title");
    const options = { ...params, choices: { [conflict.id]: "theirs" as const } };
    const selected = yield* preview(options);

    expect(selected.film.film).toEqual(smallFilm("new ending"));
    expect((yield* liveOf(id)).revision).toBe(manual);
    const result = yield* call("merge_variant", { ...options, revision: selected.revision });
    const live = yield* liveOf(id);
    const after = yield* getItem(id);

    expect(live.film).toEqual(selected.film.film);
    expect(result).toEqual({
      id,
      feedbackId,
      variantId: take.variantId,
      revision: live.revision,
      taken: 1,
      revisions: yield* revisions(after, live.revision),
    });
  }),
);

it.live("merge_variant rejects a preview that predates a manual edit", () =>
  Effect.gen(function* () {
    const { take } = yield* resolvedTake;
    const { revision } = yield* preview(take);
    const manual = yield* saveLive(take.item, smallFilm("manual ending"));

    const stale = yield* Effect.flip(call("merge_variant", { ...take, revision }));
    expect(stale).toBeInstanceOf(StaleRevision);
    expect(stale).toMatchObject({ part: "film", current: manual });
    expect((yield* liveOf(take.item)).revision).toBe(manual);
  }),
);

it.live("a stale ifMatch prevents pick, merge and restore without changing any item files", () =>
  Effect.gen(function* () {
    const saved = yield* resolvedTake;
    const { item } = yield* addFeedback(saved.request.item, { body: "Another edit" });
    const before = yield* itemFiles(item.id);

    for (const write of Object.values(writes(saved, { ifMatch: saved.ifMatch }))) {
      const stale = yield* Effect.flip(write);
      expect(stale).toBeInstanceOf(StaleRevision);
      expect(stale).toMatchObject({ part: "item", current: item.revision });
    }

    expect(yield* itemFiles(item.id)).toEqual(before);
  }),
);

it.live("restore_edit puts file-based media back and reports no live composition", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { id, dir } = yield* createItem({ title: "Export" });
    const media = "Video.mp4";
    const file = `${dir}/${media}`;
    yield* ws.writeText(file, "original");
    const { feedback } = yield* requestEdit(id, { body: "Replace", media });
    yield* ws.writeText(file, "replacement");

    const result = yield* call("restore_edit", { item: id, feedbackId: feedback.id });
    expect(yield* ws.readText(file)).toBe("original");
    expect(result).toMatchObject({ revisions: { film: NO_REVISION } });
  }),
);

it.live("restore_edit rejects feedback with no saved before version", () =>
  Effect.gen(function* () {
    const { id } = yield* createItem({ title: "Note" });
    const { feedback } = yield* addFeedback(id, { body: "Just a note" });

    const failure = yield* Effect.flip(call("restore_edit", { item: id, feedbackId: feedback.id }));
    expect(failure).toBeInstanceOf(InvalidRequest);
    expect(failure.message).toContain("no saved before version");
  }),
);

it.live("pick_variant rejects a request waiting for the board", () =>
  Effect.gen(function* () {
    const { take } = yield* openTake;
    yield* changeFeedback(take.item, take.feedbackId, (entry) => ({ ...entry, waiting: "claude" }));

    const waiting = yield* Effect.flip(call("pick_variant", take));
    expect(waiting).toBeInstanceOf(Conflict);
    expect(waiting.message).toBe(WAITING);
  }),
);

for (const name of ["pick_variant", "merge_variant", "restore_edit"] as const) {
  it.live(`${name} refuses a board claim made while acquiring the film lock`, () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const saved = yield* resolvedTake;
      const { item, feedbackId } = saved.request;

      const claim = changeFeedback(item, feedbackId, (entry) => ({
        ...entry,
        run: boardRun("new-owner"),
      })).pipe(Effect.provideService(Workspace, ws), Effect.orDie);

      const failure = yield* writes(saved)[name].pipe(
        Effect.provideService(Workspace, {
          ...ws,
          claimFolder: (rel) =>
            ws
              .claimFolder(rel)
              .pipe(
                Effect.tap((claimed) => (claimed && rel === lockOf(item) ? claim : Effect.void)),
              ),
        }),
        Effect.flip,
      );

      expect(failure).toBeInstanceOf(Conflict);
      expect(failure.message).toBe(WORKING);
      const after = yield* findFeedback(yield* getItem(item), feedbackId);
      expect(after.decision).toBeUndefined();
      expect((yield* liveOf(item)).revision).toBe(saved.baseRevision);
    }),
  );
}

it.live("a stopped --run can preview but cannot write, even when the film lock is busy", () =>
  Effect.gen(function* () {
    const saved = yield* resolvedTake;
    const { item, feedbackId } = saved.request;
    const run = boardRun("ended", "stopped");
    yield* changeFeedback(item, feedbackId, (entry) => ({ ...entry, run }));

    const stopped = Effect.provideService(McpRun, {
      token: Option.some({ item, request: feedbackId, run: run.id }),
    });

    yield* acquireLock(lockOf(item));
    const busy = yield* Effect.flip(call("pick_variant", saved.take));
    expect(busy).toBeInstanceOf(Conflict);
    expect(busy.message).toContain("being saved");
    const viewed = yield* preview(saved.take).pipe(stopped);
    expect(viewed.revision).toBe(saved.baseRevision);

    for (const write of Object.values(writes(saved))) {
      const failure = yield* Effect.flip(write.pipe(stopped));
      expect(failure).toBeInstanceOf(Conflict);
      expect(failure.message).toBe(ENDED);
    }
  }),
);
