import { Effect, Option, Schema, Struct } from "effect";
import { Toolkit } from "effect/ai";

import { canvasLayout } from "../core/canvasLayout.ts";
import { InvalidRequest } from "../core/errors.ts";
import { NO_REVISION, ownerOf } from "../core/itemRevision.ts";
import type { Planning } from "../core/planning.ts";
import { ItemPatch, ItemStatus } from "../core/schema.ts";
import { Workspace } from "../core/workspace.ts";
import { guardRun } from "./runGuard.ts";
import { Id, describe, tool, toolRunner } from "./tool.ts";

const READ_FIRST =
  "Pass the item's revision: call get_item and send its revisions.item as revision, then retry.";

/** How long a markdown doc in get_item may be before it is cut. */
const DOC_PREVIEW_CHARS = 8000;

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
  overwrites: true,
  idempotent: true,
});

const AddVideoReference = tool("add_video_reference", {
  description:
    "Download a video link into this item's references/ folder for viewing, analysis or comparison. " +
    "Returns the item-relative path. The board lists it separately and keeps the current edit in place. " +
    "For a download alone, report the saved reference without creating an item, replacing the preview or rendering.",
  parameters: Schema.Struct({ id: Id, url: Schema.NonEmptyString }),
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
            const [{ workOn }, { getItem }, { itemReferences }, { addLinkedVideo }] =
              yield* Effect.promise(() =>
                Promise.all([
                  import("../plan.ts"),
                  import("../core/items.ts"),
                  import("../core/references.ts"),
                  import("../core/linkedVideos.ts"),
                ]),
              );

            yield* workOn(id);
            const item = yield* getItem(id);

            yield* guardRun();

            const path = yield* addLinkedVideo(itemReferences(item), url);

            return { path };
          }),
        ),

      list_items: ({ status, format }) =>
        run(
          Effect.gen(function* () {
            const [{ listItems }, { awaitsDecision }] = yield* Effect.promise(() =>
              Promise.all([import("../core/items.ts"), import("../core/editVariants.ts")]),
            );

            const items = yield* listItems();

            return {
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
            };
          }),
        ),

      get_item: ({ id }) =>
        run(
          Effect.gen(function* () {
            const [
              { getItem },
              { planningRevisionDetail },
              { asAttached, loadKept },
              { loadHistory },
              { currentRevision },
              { itemReferences, listReferences },
              { pointerDetailsWith },
              { pointerBatch },
            ] = yield* Effect.promise(() =>
              Promise.all([
                import("../core/items.ts"),
                import("../core/planningFile.ts"),
                import("../core/keptStore.ts"),
                import("../core/historyStore.ts"),
                import("../core/compositionRevision.ts"),
                import("../core/references.ts"),
                import("./pointerDetails.ts"),
                import("../core/pointerEvidence.ts"),
              ]),
            );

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
            const { createCountedItem, freeVersionNote, planStatus } = yield* Effect.promise(
              () => import("../plan.ts"),
            );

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
            const [{ workOn }, { getItem }, { updateDetails }] = yield* Effect.promise(() =>
              Promise.all([
                import("../plan.ts"),
                import("../core/items.ts"),
                import("../core/history.ts"),
              ]),
            );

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
