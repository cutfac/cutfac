import { Effect, Option, Schema, Struct } from "effect";
import { Toolkit } from "effect/ai";

import { CanvasLayout, canvasLayout } from "../core/canvasLayout.ts";
import { currentRevision } from "../core/compositionRevision.ts";
import { awaitsDecision } from "../core/editVariants.ts";
import { InvalidRequest } from "../core/errors.ts";
import { updateDetails } from "../core/history.ts";
import { loadHistory } from "../core/historyStore.ts";
import { NO_REVISION, ownerOf } from "../core/itemRevision.ts";
import { getItem, listItems } from "../core/items.ts";
import { asAttached, loadKept } from "../core/keptStore.ts";
import { addLinkedVideo } from "../core/linkedVideos.ts";
import { Planning } from "../core/planning.ts";
import { planningRevisionDetail } from "../core/planningFile.ts";
import { PointerEvidence, pointerBatch } from "../core/pointerEvidence.ts";
import { itemReferences, listReferences } from "../core/references.ts";
import { Aspect, ItemDoc, ItemPatch, ItemStatus } from "../core/schema.ts";
import { Workspace } from "../core/workspace.ts";
import { createCountedItem, freeVersionNote, planStatus, workOn } from "../plan.ts";
import { PointerDetails, pointerDetailsWith } from "./pointerDetails.ts";
import { guardRun } from "./runGuard.ts";
import {
  AbsDir,
  AwaitingDecision,
  Created,
  FreeVersion,
  Id,
  describe,
  tool,
  toolRunner,
} from "./tool.ts";

const READ_FIRST =
  "Pass the item's revision: call get_item and send its revisions.item as revision, then retry.";

/** How long a markdown doc in get_item may be before it is cut. */
const DOC_PREVIEW_CHARS = 8000;

const MediaFile = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["video", "image"]),
  aspect: Schema.optional(Aspect),
  size: Schema.Finite.annotate(describe("bytes")),
  mtime: Schema.Finite.annotate(describe("epoch milliseconds")),
});

const ReferenceFile = Schema.Struct({
  path: Schema.String.annotate(
    describe("relative to the item folder, such as references/logo.png"),
  ),
  name: Schema.String,
  dir: Schema.Boolean,
  files: Schema.optional(
    Schema.Finite.annotate(describe("for a folder: files in it, all the way down")),
  ),
  size: Schema.Finite.annotate(describe("bytes; for a folder, of everything in it")),
  mtime: Schema.Finite.annotate(describe("epoch milliseconds")),
  kind: Schema.optional(Schema.Literals(["video", "image"])),
});

const ItemSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: ItemStatus,
  format: Schema.optional(Schema.String),
  media: Schema.Finite.annotate(describe("media file count")),
  openFeedback: Schema.Finite,
  awaitingDecision: AwaitingDecision,
});

const ItemDetail = Schema.Struct({
  planning: Schema.optional(Planning),
  canvas: Schema.optional(CanvasLayout),
  planningError: Schema.optional(Schema.String),
  id: Schema.String,
  dir: Schema.String,
  absDir: AbsDir,
  doc: ItemDoc,
  pointerDetails: Schema.optionalKey(PointerDetails),
  kept: Schema.optionalKey(
    Schema.Array(PointerEvidence).annotate(
      describe(
        "videos the user keeps on this item for every run, read live; read them, never edit them",
      ),
    ),
  ),
  media: Schema.Array(MediaFile),
  references: Schema.Array(ReferenceFile).annotate(
    describe(
      "files and folders the user gave this item to work from; read them, never change them",
    ),
  ),
  docs: Schema.Record(Schema.String, Schema.String).annotate(
    describe(`markdown files in the folder by name, cut at ${DOC_PREVIEW_CHARS} characters`),
  ),
  updatedAt: Schema.Finite,
  revisions: Schema.Struct({
    item: Schema.String.annotate(
      describe("item.yaml as read now; update_item takes it as revision"),
    ),
    planning: Schema.String,
    history: Schema.String,
    kept: Schema.String,
    film: Schema.String.annotate(describe("the composition's revision, or 'none' without one")),
  }).annotate(
    describe(
      "tokens of the item's files as this call read them; a write that sends one saves nothing if its file changed since",
    ),
  ),
});

const ListItems = tool("list_items", {
  description:
    "Every item in the workspace as a summary: title, status, format, media file count, and open feedback. " +
    "An item is one video and its folder. Call it to find an item's id or to see which items need work; " +
    "get_item gives one item in full, and workspace_overview gives only the counts. Returns every match " +
    "at once, with no paging.",
  parameters: Schema.Struct({
    status: Schema.optional(
      ItemStatus.annotate(
        describe(
          "only items in this status: drafting (still being made), review (handed to the user), " +
            "done or archived (the user decided)",
        ),
      ),
    ),
    format: Schema.optional(
      Schema.String.annotate(describe("only items made in this format, by id from list_formats")),
    ),
  }),
  success: Schema.Struct({ items: Schema.Array(ItemSummary) }),
  readonly: true,
});

const GetItem = tool("get_item", {
  description:
    "One item in full: item.yaml fields with its feedback, media files, the user's reference files, absolute " +
    "folder path, and any markdown docs. Call it before working on an item; list_items finds the id. " +
    "pointerDetails describes live, read-only videos attached to individual requests by message id. " +
    "A part includes saved excerpt and frame paths when available. part.now gives its current position in seconds or reports gone or unknown. " +
    "When the item has planning, canvas lays out every item in canvas units (x right, y down; top-left x/y; sizes w/h). " +
    "Figures show visible bounds and style. Arrow ends are absolute, with to naming the bound item or {row, cut}. Optional arrow motion indicates camera, subject or entrance direction. Each cut's figures are composition sketches in frame fractions. " +
    `A markdown doc is cut at ${DOC_PREVIEW_CHARS} characters, so read the file in the folder for the rest.`,
  parameters: Schema.Struct({ id: Id }),
  success: ItemDetail,
  readonly: true,
});

const CreateItem = tool("create_item", {
  description:
    "Create a content item folder with item.yaml, or bring in a folder that already holds content by passing its `id`. Returns its id and absolute folder for writing media.",
  parameters: Schema.Struct({
    title: Schema.String,
    format: Schema.optional(Schema.String),
    hook: Schema.optional(Schema.String),
    notes: Schema.optional(Schema.String),
    inputs: Schema.optional(
      Schema.Record(Schema.String, Schema.String).annotate(
        describe(
          "values for the format's inputs by input id (see get_format); defaults fill the rest",
        ),
      ),
    ),
    id: Schema.optional(
      Schema.String.annotate(
        describe(
          "explicit folder id; defaults to <format>/<slug>. An existing folder without item.yaml becomes the item as is",
        ),
      ),
    ),
  }),
  success: Schema.Struct({ ...Created.fields, freeVersion: FreeVersion }),
});

const UpdateItem = tool("update_item", {
  description:
    "Change fields of an item's item.yaml. Fields left out stay as they are, and the user can undo a change " +
    "to title, status, hook, or notes on the board. Use it to hand an item over (`status: review`), " +
    "retitle it, or record its post copy in `notes`. `sources` replaces the item's list of folders, files, and web pages that agents read when " +
    "they work on it. Send `revision` as get_item gave it in revisions.item, so a change the user made since " +
    "is never overwritten. Use add_video_reference to download a video link and resolve_feedback to close a request.",
  parameters: Schema.Struct({
    id: Id,
    revision: Schema.optionalKey(
      Schema.String.annotate(
        describe(
          "required: revisions.item from get_item; if it changed since, nothing is saved: call get_item again and retry",
        ),
      ),
    ),
    ...ItemPatch.fields,
  }),
  success: Schema.Struct({
    id: Schema.String,
    status: ItemStatus,
    updated: Schema.optional(Schema.String),
  }),
  overwrites: true,
  idempotent: true,
});

const AddVideoReference = tool("add_video_reference", {
  description:
    "Download a video link into this item's references/ folder for viewing, analysis or comparison. " +
    "Returns the item-relative path. The board lists it separately and keeps the current edit in place. " +
    "For a download alone, report the saved reference without creating an item, replacing the preview or rendering.",
  parameters: Schema.Struct({ id: Id, url: Schema.NonEmptyString }),
  success: Schema.Struct({ path: Schema.String }),
  network: true,
});

export const ItemsToolkit = Toolkit.make(
  ListItems,
  GetItem,
  CreateItem,
  UpdateItem,
  AddVideoReference,
);

/** planning without the board's canvas fields, which get_item shows separately as a layout. */
const withoutCanvas = (planning: Planning) => ({
  version: planning.version,
  ...(planning.revision !== undefined && { revision: planning.revision }),
  created: planning.created,
  ...(planning.current !== undefined && { current: planning.current }),
  versions: planning.versions,
  drafts: planning.drafts,
});

export const itemsHandlers = ItemsToolkit.toLayer(
  Effect.gen(function* () {
    const run = yield* toolRunner;

    return ItemsToolkit.of({
      add_video_reference: ({ id, url }) =>
        run(
          Effect.gen(function* () {
            yield* workOn(id);
            const item = yield* getItem(id);

            yield* guardRun();

            const path = yield* addLinkedVideo(itemReferences(item), url);

            return { path };
          }),
        ),

      list_items: ({ status, format }) =>
        run(
          Effect.map(listItems(), (items) => ({
            items: items
              .filter(
                (item) =>
                  (status === undefined || item.doc.status === status) &&
                  (format === undefined || item.doc.format === format),
              )
              .map((item) => ({
                id: item.id,
                title: item.doc.title,
                status: item.doc.status,
                format: item.doc.format,
                media: item.media.length,
                openFeedback: item.doc.feedback.filter((f) => f.status === "open").length,
                awaitingDecision: item.doc.feedback.filter(awaitsDecision).length,
              })),
          })),
        ),

      get_item: ({ id }) =>
        run(
          Effect.gen(function* () {
            const ws = yield* Workspace;
            const item = yield* getItem(id);

            const docs = yield* Effect.forEach(item.docs, (name) =>
              Effect.map(ws.readText(`${item.dir}/${name}`), (text): readonly [string, string] => [
                name,
                text.slice(0, DOC_PREVIEW_CHARS),
              ]),
            );

            const read = yield* planningRevisionDetail(item);
            const detail = read.shown;
            const planning = "planning" in detail ? detail.planning : undefined;
            const resolve = yield* pointerBatch;
            const details = pointerDetailsWith(resolve);
            const keptRead = yield* loadKept(item.id);
            const { kept } = keptRead.kept;
            const history = yield* loadHistory(item);
            const film = yield* currentRevision(item);

            const keptEvidence =
              kept.length === 0 ? {} : { kept: yield* resolve(item.id, ...asAttached(kept)) };

            const plan =
              planning === undefined
                ? detail
                : { planning: withoutCanvas(planning), canvas: canvasLayout(planning) };

            return {
              ...Struct.omit(item, ["revision"]),
              ...plan,
              ...(yield* details(id, item.doc.feedback)),
              ...keptEvidence,
              absDir: yield* ws.abs(item.dir),
              references: yield* listReferences(itemReferences(item)),
              docs: Object.fromEntries(docs),
              revisions: {
                item: item.revision,
                planning: read.revision,
                history: history.revision,
                kept: keptRead.revision,
                film: Option.isSome(film) ? film.value.revision : NO_REVISION,
              },
            };
          }),
        ),

      create_item: (input) =>
        run.write(
          Effect.gen(function* () {
            const ws = yield* Workspace;
            const item = yield* createCountedItem(input);

            return {
              id: item.id,
              absDir: yield* ws.abs(item.dir),
              freeVersion: Option.getOrUndefined(freeVersionNote(yield* planStatus())),
            };
          }),
        ),

      update_item: ({ id, revision, ...patch }) =>
        run(
          Effect.gen(function* () {
            yield* workOn(id);

            yield* guardRun();

            if (revision === undefined || revision.trim() === "")
              return yield* new InvalidRequest({ message: READ_FIRST });
            const located = yield* getItem(id);

            const item = yield* updateDetails(id, patch, {
              owner: ownerOf(located),
              item: revision,
            });

            return {
              id: item.id,
              status: item.doc.status,
              updated: item.doc.updated,
            };
          }),
        ),
    });
  }),
);
