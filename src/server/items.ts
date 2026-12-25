import { Effect, Option, Schema, Struct } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { RunRegistry } from "../core/agentRun.ts";
import type { Approval } from "../core/approval.ts";
import { sourceFile } from "../core/compositionRevision.ts";
import { awaitsDecision } from "../core/editVariants.ts";
import { loadHistory } from "../core/historyStore.ts";
import { checkOwner, IfMatch, ownerOf } from "../core/itemRevision.ts";
import { type Item, getItem, listItems } from "../core/items.ts";
import { keptRevisionDetail } from "../core/keptStore.ts";
import { addLinkedVideo } from "../core/linkedVideos.ts";
import { importMedia } from "../core/mediaImport.ts";
import { PlanningChange } from "../core/planning.ts";
import { planningRevisionDetail } from "../core/planningFile.ts";
import { changePlanningWithRevision } from "../core/planningStore.ts";
import {
  addReferences,
  itemReferences,
  listReferences,
  removeReference,
  type ReferenceCheck,
} from "../core/references.ts";
import { readRender } from "../core/render.ts";
import { DRAFT_FRAME, MAX_PREVIEW_BYTES } from "../core/renderProgress.ts";
import { videoId } from "../core/sceneSchema.ts";
import { frameRate, verifyItem } from "../core/verify.ts";
import { Workspace } from "../core/workspace.ts";
import { createCountedItem, workOn } from "../plan.ts";
import { trackUsage } from "../usageStats.ts";
import { planningAnswer } from "./planningAnswer.ts";
import { json, withId } from "./respond.ts";
import { applyScenes, sceneTrack, trim } from "./scenes.ts";
import { MediaForm, ReferencesForm, uploadsOf } from "./uploads.ts";

const NewItemBody = Schema.Struct({
  title: Schema.String,
  format: Schema.optional(Schema.NonEmptyString),
  hook: Schema.optional(Schema.String),
  notes: Schema.optional(Schema.String),
  inputs: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const PlanningBody = Schema.Struct({ change: PlanningChange, ifMatch: Schema.optional(IfMatch) });

/** `expect`: the reference as the board listed it, so a file put under its name since stays. */
const ReferenceBody = Schema.Struct({
  ifMatch: Schema.optional(IfMatch),
  path: Schema.NonEmptyString,
  expect: Schema.Struct({ size: Schema.Finite, mtime: Schema.Finite }),
});

/** A video link to download into an item's references. */
const LinkBody = Schema.Struct({ url: Schema.NonEmptyString, ifMatch: Schema.optional(IfMatch) });

/** Re-read the item: copying what was dropped can take until after another video took the id. */
const ownerCheck = (id: string, ifMatch: IfMatch | undefined): ReferenceCheck =>
  ifMatch === undefined
    ? Effect.void
    : Effect.flatMap(getItem(id), (item) => checkOwner(ifMatch, ownerOf(item)));

const FrameRateQuery = Schema.Struct({ id: Schema.NonEmptyString, file: Schema.NonEmptyString });

/**
 * What the board shows for one item: the item, its markdown docs, its undo history, the agent's
 * last frame review of each video, its reference files, and whether an agent is on it.
 */
export const itemDetail = Effect.fn("server.itemDetail")(function* (item: Item) {
  const ws = yield* Workspace;
  const runs = yield* RunRegistry;

  const docs = yield* Effect.forEach(
    item.docs,
    (name) =>
      Effect.map(ws.readText(`${item.dir}/${name}`), (text): [string, string] => [name, text]),
    { concurrency: 4 },
  );

  const draft =
    item.media.length === 0
      ? yield* Effect.option(ws.stat(`${item.dir}/${DRAFT_FRAME}`))
      : Option.none();

  const active = yield* runs.active(item.id);
  const planning = yield* planningRevisionDetail(item);
  const kept = yield* keptRevisionDetail(item);
  const history = yield* loadHistory(item);

  return {
    ...Struct.omit(item, ["revision"]),
    ...planning.shown,
    ...kept.shown,
    hasComposition: yield* ws.exists(sourceFile(item)),
    sequence: Option.getOrUndefined(
      yield* sceneTrack(item).pipe(Effect.orElseSucceed(Option.none)),
    ),
    draftFrame: Option.getOrUndefined(
      Option.map(
        Option.filter(draft, ({ size }) => size > 0 && size <= MAX_PREVIEW_BYTES),
        ({ mtime }) => mtime,
      ),
    ),
    docs: Object.fromEntries(docs),
    history: history.doc,
    references: yield* listReferences(itemReferences(item)),
    running: Option.isSome(active),
    active: Option.getOrUndefined(
      Option.map(active, ({ input: { agent, model, effort } }) => ({ agent, model, effort })),
    ),
    revisions: {
      item: item.revision,
      planning: planning.revision,
      history: history.revision,
      kept: kept.revision,
    },
  };
});

/** How many of the run's asks wait on the user to let it use a tool, and how many to answer it. */
const asked = (pending: ReadonlyArray<Approval>) => {
  const questions = pending.filter((approval) => approval.kind === "question").length;

  return { approvals: pending.length - questions, questions };
};

/**
 * What the gallery shows of an item: its requests still open or waiting for the user's decision,
 * whether an agent works on it and how many of its asks wait for an answer, and its render while
 * it goes on or after it failed, so a tile can say what waits for the user and what is under way.
 */
const itemSummary = Effect.fn("server.itemSummary")(function* (
  item: Item,
  active: readonly string[],
) {
  const runs = yield* RunRegistry;

  // One item's unreadable render shouldn't keep the whole gallery from loading.
  const render = yield* readRender(item.id).pipe(
    Effect.tapError(Effect.logWarning),
    Effect.orElseSucceed(Option.none),
  );

  const { feedback } = item.doc;

  return {
    id: item.id,
    revision: item.revision,
    created: item.doc.created,
    dir: item.dir,
    title: item.doc.title,
    status: item.doc.status,
    format: item.doc.format,
    hook: item.doc.hook,
    openFeedback: feedback.filter((f) => f.status === "open").length,
    requests: feedback.filter((f) => f.status === "open" || awaitsDecision(f)),
    running: active.length > 0,
    ...asked((yield* Effect.forEach(active, runs.pending)).flat()),
    render: Option.getOrUndefined(
      Option.filter(render, ({ status }) => status === "running" || status === "failed"),
    ),
    hasComposition: yield* (yield* Workspace).exists(sourceFile(item)),
    media: item.media,
    updatedAt: item.updatedAt,
  };
});

/** Files dropped, pasted or picked on the board, kept as the item's references. */
const addReferencesRoute = Effect.fn("server.addReferences")(function* (id: string) {
  const form = yield* HttpServerRequest.schemaBodyMultipart(ReferencesForm);
  const ifMatch = form.owner === undefined ? undefined : { owner: form.owner };
  const item = yield* getItem(id);
  yield* checkOwner(ifMatch, ownerOf(item));
  const uploads = yield* uploadsOf(form);
  const added = yield* addReferences(itemReferences(item), uploads, ownerCheck(id, ifMatch));

  return { item: yield* itemDetail(yield* getItem(id)), added };
});

export const itemRoutes = HttpRouter.addAll([
  json(
    "POST",
    "/api/item/planning",
    withId((id) =>
      Effect.gen(function* () {
        const { change, ifMatch } = yield* HttpServerRequest.schemaBodyJson(PlanningBody);
        yield* workOn(id);

        return planningAnswer(yield* changePlanningWithRevision(id, change, ifMatch));
      }),
    ),
  ),
  json("POST", "/api/item/scene/trim", trim),
  json("POST", "/api/item/scenes/apply", applyScenes),
  json(
    "GET",
    "/api/items",
    Effect.gen(function* () {
      const items = yield* listItems();
      const active = yield* (yield* RunRegistry).activeKeys;

      return yield* Effect.forEach(
        items,
        (item) =>
          itemSummary(
            item,
            active.filter((key) => videoId(key) === item.id),
          ),
        {
          concurrency: "unbounded",
        },
      );
    }),
  ),
  json(
    "POST",
    "/api/items",
    Effect.flatMap(HttpServerRequest.schemaBodyJson(NewItemBody), (body) =>
      createCountedItem(body).pipe(
        Effect.tap(() => trackUsage("video_created", { template: body.format !== undefined })),
        Effect.flatMap(itemDetail),
      ),
    ),
  ),
  json(
    "GET",
    "/api/item",
    withId((id) => Effect.flatMap(getItem(id), itemDetail)),
  ),
  json(
    "POST",
    "/api/item/media",
    withId((id) =>
      Effect.gen(function* () {
        const { file, owner } = yield* HttpServerRequest.schemaBodyMultipart(MediaForm);
        const ifMatch = owner === undefined ? undefined : { owner };
        const { item } = yield* importMedia(id, file.path, file.name, ifMatch);

        return yield* itemDetail(item);
      }),
    ),
  ),
  json("POST", "/api/item/references", withId(addReferencesRoute)),
  json(
    "POST",
    "/api/item/references/link",
    withId((id) =>
      Effect.gen(function* () {
        const { url, ifMatch } = yield* HttpServerRequest.schemaBodyJson(LinkBody);
        const item = yield* getItem(id);
        yield* checkOwner(ifMatch, ownerOf(item));
        const added = yield* addLinkedVideo(itemReferences(item), url, ownerCheck(id, ifMatch));

        return { item: yield* itemDetail(yield* getItem(id)), added: [added] };
      }),
    ),
  ),
  json(
    "POST",
    "/api/item/references/remove",
    withId((id) =>
      Effect.gen(function* () {
        const { path, expect, ifMatch } = yield* HttpServerRequest.schemaBodyJson(ReferenceBody);
        yield* removeReference(yield* getItem(id), path, expect, ifMatch);

        return yield* itemDetail(yield* getItem(id));
      }),
    ),
  ),
  json("GET", "/api/item/verify", withId(verifyItem)),
  json(
    "GET",
    "/api/item/frame-rate",
    Effect.gen(function* () {
      const { id, file } = yield* HttpServerRequest.schemaSearchParams(FrameRateQuery);

      return { fps: yield* frameRate(id, file) };
    }),
  ),
]);
