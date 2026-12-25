import { Schema } from "effect";

import type { CanvasTarget } from "../../../src/core/canvasChange.ts";
import { HistoryDoc } from "../../../src/core/historySchema.ts";
import type { IfMatch } from "../../../src/core/itemRevision.ts";
import { KeptEntryView, type KeptChange } from "../../../src/core/keptPointers.ts";
import { Planning, type PlanningChange } from "../../../src/core/planning.ts";
import { SceneTrack } from "../../../src/core/sceneSchema.ts";
import {
  AgentChoice,
  AgentName,
  type Delivery,
  Feedback,
  ItemDoc,
  type ItemPatch,
  type ItemPointer,
  ItemStatus,
  ModelSettings,
  type Region,
} from "../../../src/core/schema.ts";
import type { ShotRef } from "../../../src/core/shotRef.ts";
import { PartPreview } from "../../../src/core/variantMergeSchema.ts";
import type { Variant } from "../../../src/core/variantSchema.ts";
import { VideoPreview } from "../../../src/core/videoPreviewSchema.ts";
import { RenderState } from "../lib/render.ts";
import { Ok, q, request, send, uploadForm, type Upload } from "./client.ts";

export {
  Delivery,
  Feedback,
  type FollowUp,
  ItemPatch,
  ItemPointer,
  ItemSource,
  MAX_ITEM_POINTERS,
  PointerObservation,
  Region,
  ITEM_STATUSES as STATUSES,
  ItemStatus as Status,
} from "../../../src/core/schema.ts";

export { Variant } from "../../../src/core/variantSchema.ts";

export {
  DetailsChange,
  HistoryDoc,
  HistoryEntry,
  MediaChange,
  MediaVersion,
  type DetailField,
  type MediaCause,
} from "../../../src/core/historySchema.ts";

export const MediaKind = Schema.Literals(["video", "image"]);

export type MediaKind = typeof MediaKind.Type;

export const Media = Schema.Struct({
  name: Schema.String,
  kind: MediaKind,
  aspect: Schema.optionalKey(Schema.String),
  size: Schema.Finite,
  mtime: Schema.Finite,
});

export type Media = typeof Media.Type;

export const Reference = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  dir: Schema.Boolean,
  files: Schema.optionalKey(Schema.Finite),
  size: Schema.Finite,
  mtime: Schema.Finite,
  kind: Schema.optionalKey(MediaKind),
});

export type Reference = typeof Reference.Type;

export const ItemSummary = Schema.Struct({
  revision: Schema.String,
  hasComposition: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  created: Schema.optionalKey(Schema.String),
  dir: Schema.String,
  title: Schema.String,
  status: ItemStatus,
  format: Schema.optionalKey(Schema.String),
  hook: Schema.optionalKey(Schema.String),
  openFeedback: Schema.Finite,
  requests: Schema.Array(Feedback),
  running: Schema.Boolean,
  approvals: Schema.Finite,
  questions: Schema.Finite,
  render: Schema.optionalKey(RenderState),
  media: Schema.Array(Media),
  updatedAt: Schema.Finite,
});

export type ItemSummary = typeof ItemSummary.Type;

const Revisions = Schema.Struct({
  item: Schema.String,
  planning: Schema.String,
  history: Schema.String,
  kept: Schema.String,
});

export const ItemDetail = Schema.Struct({
  revisions: Revisions,
  hasComposition: Schema.optionalKey(Schema.Boolean),
  kept: Schema.optionalKey(Schema.Array(KeptEntryView)),
  keptError: Schema.optionalKey(Schema.String),
  planning: Schema.optionalKey(Planning),
  planningError: Schema.optionalKey(Schema.String),
  id: Schema.String,
  sequence: Schema.optionalKey(SceneTrack),
  dir: Schema.String,
  draftFrame: Schema.optionalKey(Schema.Finite),
  running: Schema.Boolean,
  active: Schema.optionalKey(Schema.Struct({ agent: AgentName, ...ModelSettings.fields })),
  media: Schema.Array(Media),
  references: Schema.Array(Reference),
  docs: Schema.Record(Schema.String, Schema.String),
  doc: ItemDoc,
  history: HistoryDoc,
  updatedAt: Schema.Finite,
});

export type ItemDetail = typeof ItemDetail.Type;

export const PlanningResult = Schema.Struct({ planning: Planning, revision: Schema.String });

export type PlanningResult = typeof PlanningResult.Type;

export const EditReceipt = Schema.Struct({
  item: ItemDetail,
  feedbackId: Schema.String,
  sent: AgentChoice,
  steered: Schema.optional(Schema.Boolean),
  warnings: Schema.Array(Schema.String),
  prompt: Schema.optional(Schema.String),
});

export type EditReceipt = typeof EditReceipt.Type;

export const OpenFeedback = Schema.Struct({
  item: Schema.String,
  title: Schema.String,
  feedback: Feedback,
});

export type OpenFeedback = typeof OpenFeedback.Type;

const MediaReport = Schema.Struct({
  file: Schema.String,
  ok: Schema.Boolean,
  checks: Schema.Array(
    Schema.Struct({ name: Schema.String, ok: Schema.Boolean, detail: Schema.String }),
  ),
});

export type MediaReport = typeof MediaReport.Type;

export interface EditInput extends ModelSettings {
  ifMatch?: IfMatch;
  storyboard?: NonNullable<Feedback["storyboard"]>;
  creative?: NonNullable<Feedback["creative"]>;
  canvas?: CanvasTarget;
  requestKey?: string;
  revision?: string;
  delivery?: Delivery;
  body: string;
  media?: string;
  timecode?: number;
  end?: number;
  region?: Region;
  shot?: ShotRef;
  attachments?: ReadonlyArray<string>;
  pointers?: ReadonlyArray<ItemPointer>;
  variants?: number;
  agent: AgentChoice;
  /** The language the user reads the board in, which the agent writes to them in. */
  locale?: string;
}

export interface NewFeedback {
  ifMatch?: IfMatch;
  body: string;
  media?: string;
  timecode?: number;
  attachments?: ReadonlyArray<string>;
  pointers?: ReadonlyArray<ItemPointer>;
}

export interface NewItem {
  title: string;
  format?: string;
  inputs?: Record<string, string>;
}

interface MergeBody {
  readonly feedbackId: string;
  readonly variantId: string;
  readonly choices?: Readonly<Record<string, "mine" | "theirs">>;
  readonly split?: boolean;
}

const Prompt = Schema.Struct({ prompt: Schema.String });

const Added = Schema.Struct({ item: ItemDetail, added: Schema.Array(Schema.String) });

export interface PreviewKey {
  id: string;
  file: string;
  size: number;
  mtime: number;
}

export const itemApi = {
  trimScene: (id: string, version: number, start: number, end: number) =>
    send(Ok, "POST", `/api/item/scene/trim${q(id)}`, { version, start, end }),
  applyScenes: (id: string, batch: string, master: number, versions: readonly number[]) =>
    send(Ok, "POST", `/api/item/scenes/apply${q(id)}`, { batch, master, versions }),
  items: () => request(Schema.Array(ItemSummary), "/api/items"),
  item: (id: string, signal?: AbortSignal) =>
    request(ItemDetail, `/api/item${q(id)}`, signal && { signal }),
  changePlanning: (id: string, change: PlanningChange, signal?: AbortSignal, ifMatch?: IfMatch) =>
    send(PlanningResult, "POST", `/api/item/planning${q(id)}`, { change, ifMatch }, signal),
  createItem: (input: NewItem) => send(ItemDetail, "POST", "/api/items", input),
  updateItem: (id: string, patch: ItemPatch, ifMatch?: IfMatch) =>
    send(ItemDetail, "PATCH", `/api/item${q(id)}`, { ...patch, ifMatch }),
  changeKept: (id: string, change: KeptChange, ifMatch?: IfMatch) =>
    send(ItemDetail, "POST", `/api/item/kept${q(id)}`, { ...change, ifMatch }),
  uploadMedia: (id: string, file: File, ifMatch?: IfMatch) => {
    const form = new FormData();
    form.set("file", file);

    if (ifMatch !== undefined) form.set("owner", ifMatch.owner);

    return request(ItemDetail, `/api/item/media${q(id)}`, { method: "POST", body: form });
  },
  uploadReferences: (id: string, uploads: ReadonlyArray<Upload>, ifMatch?: IfMatch) =>
    request(Added, `/api/item/references${q(id)}`, {
      method: "POST",
      body: uploadForm(uploads, ifMatch !== undefined ? { owner: ifMatch.owner } : {}),
    }),
  addLinkedVideo: (id: string, url: string, ifMatch?: IfMatch) =>
    send(Added, "POST", `/api/item/references/link${q(id)}`, {
      url,
      ...(ifMatch !== undefined && { ifMatch }),
    }),
  removeReference: (
    id: string,
    path: string,
    expect: Pick<Reference, "size" | "mtime">,
    ifMatch?: IfMatch,
  ) =>
    send(ItemDetail, "POST", `/api/item/references/remove${q(id)}`, {
      path,
      expect,
      ...(ifMatch !== undefined && { ifMatch }),
    }),
  addFeedback: (id: string, input: NewFeedback) =>
    send(ItemDetail, "POST", `/api/item/feedback${q(id)}`, input),
  resolveFeedback: (id: string, feedbackId: string, resolution?: string, ifMatch?: IfMatch) =>
    send(ItemDetail, "POST", `/api/item/feedback/resolve${q(id)}`, {
      feedbackId,
      ifMatch,
      ...(resolution !== undefined && { resolution }),
    }),
  requestEdit: (id: string, input: EditInput, signal?: AbortSignal) =>
    send(EditReceipt, "POST", `/api/item/edit${q(id)}`, input, signal),
  runEdit: (id: string, feedbackId: string, agent: AgentName, settings: ModelSettings) =>
    send(Ok, "POST", `/api/item/edit/run${q(id)}`, { feedbackId, agent, ...settings }),
  continueEdits: (id: string) => send(Ok, "POST", `/api/item/edit/continue${q(id)}`, {}),
  cancelWaiting: (
    id: string,
    target?: { feedbackId: string } | { feedbackIds: readonly string[] },
    ifMatch?: IfMatch,
  ) => send(ItemDetail, "POST", `/api/item/edit/cancel${q(id)}`, { ...target, ifMatch }),
  rewordWaiting: (
    id: string,
    feedbackId: string,
    body: string,
    seenBody?: string,
    ifMatch?: IfMatch,
  ) =>
    send(ItemDetail, "POST", `/api/item/edit/reword${q(id)}`, {
      feedbackId,
      body,
      seenBody,
      ifMatch,
    }),
  stopEdit: (id: string) => send(Ok, "POST", `/api/item/edit/stop${q(id)}`, {}),
  editPrompt: (id: string, feedbackId: string) =>
    request(Prompt, `/api/item/edit/prompt${q(id)}&feedbackId=${encodeURIComponent(feedbackId)}`),
  approveEdit: (id: string, feedbackId: string, ifMatch?: IfMatch) =>
    send(ItemDetail, "POST", `/api/item/edit/approve${q(id)}`, { feedbackId, ifMatch }),
  pickVariant: (id: string, feedbackId: string, variant: Variant, ifMatch?: IfMatch) =>
    send(ItemDetail, "POST", `/api/item/edit/pick${q(id)}`, {
      feedbackId,
      variantId: variant.id,
      file: variant.file,
      revision: variant.revision,
      ifMatch,
    }),
  previewMerge: (id: string, body: MergeBody) =>
    send(PartPreview, "POST", `/api/item/edit/merge/preview${q(id)}`, body),
  applyMerge: (id: string, body: MergeBody & { readonly revision: string }, ifMatch?: IfMatch) =>
    send(ItemDetail, "POST", `/api/item/edit/merge${q(id)}`, { ...body, ifMatch }),
  restoreEdit: (id: string, feedbackId: string, ifMatch?: IfMatch) =>
    send(ItemDetail, "POST", `/api/item/edit/restore${q(id)}`, { feedbackId, ifMatch }),
  pruneVersions: (id: string, ifMatch?: IfMatch) =>
    send(ItemDetail, "POST", `/api/item/edit/prune${q(id)}`, { ifMatch }),
  undo: (id: string, ifMatch?: IfMatch, entry?: string) =>
    send(ItemDetail, "POST", `/api/item/history/undo${q(id)}`, { ifMatch, entry }),
  redo: (id: string, ifMatch?: IfMatch, entry?: string) =>
    send(ItemDetail, "POST", `/api/item/history/redo${q(id)}`, { ifMatch, entry }),
  restoreVersion: (id: string, versionId: string, ifMatch?: IfMatch, entry?: string) =>
    send(ItemDetail, "POST", `/api/item/history/version${q(id)}`, { versionId, ifMatch, entry }),
  verify: (id: string) => request(Schema.Array(MediaReport), `/api/item/verify${q(id)}`),
  preview: ({ id, file, size, mtime }: PreviewKey, signal: AbortSignal) =>
    request(
      Schema.NullOr(VideoPreview),
      `/api/item/preview${q(id)}&file=${encodeURIComponent(file)}&size=${size}&mtime=${mtime}`,
      { signal },
    ),
  savePreview: (key: PreviewKey, preview: VideoPreview) =>
    send(Schema.Struct({ saved: Schema.Boolean }), "POST", "/api/item/preview", {
      ...key,
      preview,
    }),
  frameRate: (id: string, file: string) =>
    request(
      Schema.Struct({ fps: Schema.Finite }),
      `/api/item/frame-rate${q(id)}&file=${encodeURIComponent(file)}`,
    ),
  feedback: () => request(Schema.Array(OpenFeedback), "/api/feedback"),
};
