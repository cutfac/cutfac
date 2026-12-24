import { Schema, SchemaTransformation } from "effect";

import { CanvasRequest, CanvasTarget } from "./canvasChange.ts";
import { FrameRange, SelectionAnchor } from "./compositionTime.ts";
import { CreativeRequest, planningOnly } from "./creative.ts";
import { Url, describe, withDefault, FrameBox, insideFrame } from "./schemaFields.ts";
import { ShotRef } from "./shotRef.ts";
import { StoryboardEdit } from "./storyboard.ts";
import { MAX_VARIANTS, Variants } from "./variantSchema.ts";

/**
 * An agent works on an item while it is drafting and hands it over in review; the user decides
 * whether it is done or archived.
 */
export const ITEM_STATUSES = ["drafting", "review", "done", "archived"] as const;

export const ItemStatus = Schema.Literals(ITEM_STATUSES);

export type ItemStatus = typeof ItemStatus.Type;

/** Statuses earlier versions wrote. */
const RETIRED_STATUSES = ["idea", "approved", "scheduled", "published"] as const;

type RetiredStatus = (typeof RETIRED_STATUSES)[number];

/** The status a status from an earlier version reads as now. */
export function currentStatus(status: ItemStatus | RetiredStatus): ItemStatus {
  switch (status) {
    case "idea":
      return "drafting";
    case "approved":
    case "scheduled":
    case "published":
      return "done";
    default:
      return status;
  }
}

/** A status as item.yaml and history.yaml hold it, where earlier versions' statuses may remain. */
export const StoredItemStatus = Schema.Literals([...ITEM_STATUSES, ...RETIRED_STATUSES]).pipe(
  Schema.decodeTo(
    ItemStatus,
    SchemaTransformation.transform<ItemStatus, ItemStatus | RetiredStatus>({
      decode: currentStatus,
      encode: (status) => status,
    }),
  ),
);

export const ASPECTS = ["9x16", "4x5", "3x4", "1x1", "16x9"] as const;

export const Aspect = Schema.Literals(ASPECTS);

export type Aspect = typeof Aspect.Type;

export const AGENTS = ["claude", "codex", "opencode", "antigravity"] as const;

export const AgentName = Schema.Literals(AGENTS);

export type AgentName = typeof AgentName.Type;

export const AGENT_BINARY: Readonly<Record<AgentName, string>> = {
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
  antigravity: "agy",
};

export const agentBinary = (agent: AgentName): string => AGENT_BINARY[agent];

export const isAcpAgent = (agent: AgentName): boolean =>
  agent === "opencode" || agent === "antigravity";

/** Where an edit request goes: an agent CLI, or the queue for a later copy-paste. */
export const AgentChoice = Schema.Literals([...AGENTS, "queue"]);

export type AgentChoice = typeof AgentChoice.Type;

export const Delivery = Schema.Literals(["steer", "queue"]);

export type Delivery = typeof Delivery.Type;

/** A model as its agent CLI names it: an alias such as `opus`, or a full id. */
export const ModelName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][\w.:[\]-]*(?:\/[A-Za-z0-9][\w.:[\]-]*)*$/),
  Schema.isMaxLength(100),
);

/** How hard the agent thinks, in its CLI's words, such as `low` or `high`. */
export const Effort = Schema.String.check(Schema.isPattern(/^[a-z]+$/), Schema.isMaxLength(20));

/** The model and effort a run uses; one left out is whatever the agent CLI defaults to. */
export const ModelSettings = Schema.Struct({
  model: Schema.optional(ModelName),
  effort: Schema.optional(Effort),
});

export type ModelSettings = typeof ModelSettings.Type;

/** The agent, model, and effort that take an edit request. */
export interface AgentPick extends ModelSettings {
  readonly agent: AgentName;
}

/** cutfac.yaml at the workspace root. Paths are workspace-relative. */
export const WorkspaceConfig = Schema.Struct({
  name: Schema.String,
  paths: Schema.Struct({
    formats: Schema.String.pipe(withDefault("formats")),
    items: Schema.String.pipe(withDefault("items")),
    learned: Schema.String.pipe(withDefault("learned")),
  }).pipe(withDefault({})),
  agent: Schema.Struct({
    default: AgentChoice.pipe(withDefault("claude")),
  }).pipe(withDefault({})),
});

export type WorkspaceConfig = typeof WorkspaceConfig.Type;

const Seconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

/** A box drawn on one frame. Coordinates are fractions (0–1) of the frame size. */
export const Region = Schema.Struct({
  ...FrameBox.fields,
  at: Seconds.annotate(describe("seconds into the media of the frame the box is on")),
}).check(insideFrame);

export type Region = typeof Region.Type;

/** Files generated for the agent, item-relative. */
export const EditContext = Schema.Struct({
  anchor: Schema.optionalKey(SelectionAnchor),
  revision: Schema.optional(Schema.String),
  beforeRevision: Schema.optional(Schema.String),
  afterRevision: Schema.optional(Schema.String),
  master: Schema.optional(Schema.String),
  clip: Schema.optional(
    Schema.String.annotate(describe("the selected range cut out of the media")),
  ),
  frame: Schema.optional(
    Schema.String.annotate(describe("frame image with the region drawn on it")),
  ),
  before: Schema.optional(
    Schema.String.annotate(describe("snapshot of the media when work on the request began")),
  ),
  after: Schema.optional(
    Schema.String.annotate(describe("snapshot of the media once the request was handled")),
  ),
  preparing: Schema.optional(
    Schema.Boolean.annotate(describe("the request's context files are still being made")),
  ),
  warnings: Schema.optional(
    Schema.Array(Schema.String).annotate(describe("context files that could not be made, and why")),
  ),
});

export type EditContext = typeof EditContext.Type;

export const AgentRun = Schema.Struct({
  agent: AgentName,
  ...ModelSettings.fields,
  status: Schema.Literals(["running", "done", "failed", "stopped"]),
  startedAt: Schema.String,
  finishedAt: Schema.optional(Schema.String),
  reply: Schema.optional(Schema.String),
  suggestion: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  /** It failed because the agent isn't signed in, or its sign-in stopped working. */
  signedOut: Schema.optional(Schema.Boolean),
  /** How many runs on the item in a row failed, ending with this one; left out when it didn't fail. */
  failedInARow: Schema.optional(Schema.Int),
  /** The agent compacted the conversation during the run, so it goes on from a summary. */
  compacted: Schema.optional(Schema.Boolean),
  /**
   * Whether a change of effort alone keeps the agent's prompt cache for the conversation, as the
   * agent said during the run; left out when it did not say.
   */
  effortKeepsCache: Schema.optional(Schema.Boolean),
  /** The id of this run; its MCP server acts only while this run is running. */
  id: Schema.optional(Schema.String),
  /** The app server process that runs it. */
  host: Schema.optional(Schema.Int),
  /** Its MCP server holds the run token, so an agent without it cannot write to the request. */
  owned: Schema.optional(Schema.Boolean),
  /** The app closed before the run ended. */
  interrupted: Schema.optional(Schema.Boolean),
});

export type AgentRun = typeof AgentRun.Type;

/** A range and an optional box: what a comment or edit request points at. */
const targetFields = {
  media: Schema.optional(
    Schema.String.annotate(describe("item-relative media file the comment is about")),
  ),
  timecode: Schema.optional(Seconds.annotate(describe("start of the range, seconds"))),
  end: Schema.optional(Seconds.annotate(describe("end of the range, seconds"))),
  region: Schema.optional(Region),
};

/** Files the user put in with a request, kept in the item's references folder. */
const attachments = Schema.optional(
  Schema.Array(Schema.String).annotate(
    describe("item-relative files under references/ the user attached to the request"),
  ),
);

const rangeIsOrdered = Schema.makeFilter(
  (t: { readonly timecode?: number | undefined; readonly end?: number | undefined }) =>
    t.end === undefined ||
    (t.timecode !== undefined && t.end > t.timecode) ||
    "Range end must come after its start",
  { title: "ordered range" },
);

export const MAX_ITEM_POINTERS = 5;

/** A saved version of another video, in full or by cut, range, frame or box. */
export const PointerPart = Schema.Struct({
  key: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)),
  revision: Schema.NonEmptyString,
  timecode: Schema.optional(Seconds),
  end: Schema.optional(Seconds),
  region: Schema.optional(Region),
  shot: Schema.optional(ShotRef),
  frame: Schema.optional(Schema.String),
}).check(
  Schema.makeFilter(
    ({ shot, timecode, end, region }) =>
      shot === undefined ||
      (timecode !== undefined && end !== undefined && region === undefined) ||
      "A cut part needs its range and no box",
  ),
  rangeIsOrdered,
);

export type PointerPart = typeof PointerPart.Type;

/** A live reference to another workspace video for one request. */
export const ItemPointer = Schema.Struct({
  kind: Schema.Literal("item"),
  item: Schema.Struct({ id: Schema.NonEmptyString, created: Schema.optional(Schema.String) }),
  part: Schema.optional(PointerPart),
});

export type ItemPointer = typeof ItemPointer.Type;

/** The identity an attachment is deduplicated by: its part key, or the video id for a whole video. */
export const pointerKey = (pointer: ItemPointer): string => pointer.part?.key ?? pointer.item.id;

export const PointerObservation = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  key: Schema.optional(Schema.String),
  opened: Schema.optional(Schema.String),
  frames: Schema.optional(FrameRange),
  anchor: Schema.optionalKey(SelectionAnchor),
  evidence: Schema.optional(
    Schema.Struct({
      excerpt: Schema.String,
      frame: Schema.optional(Schema.String),
    }),
  ),
});

export type PointerObservation = typeof PointerObservation.Type;

const pointers = Schema.optional(
  Schema.Array(ItemPointer).annotate(
    describe(
      "other videos in the workspace the user attached to the request; the agent reads them live",
    ),
  ),
);

const locale = Schema.optional(
  Schema.NonEmptyString.annotate(
    describe(
      "the language the user reads the board in, such as ko; the agent writes to them in it",
    ),
  ),
);

const observed = (videos: string) =>
  Schema.optional(
    Schema.Array(PointerObservation).annotate(
      describe(`${videos} titles when the request was taken`),
    ),
  );

const messageFields = {
  id: Schema.String,
  at: Schema.String,
  body: Schema.String,
  ...targetFields,
  attachments,
  pointers,
  pointerObservations: observed("the attached videos'"),
  context: Schema.optional(EditContext),
};

const requestKey = Schema.optional(
  Schema.NonEmptyString.check(Schema.isMaxLength(96)).annotate(
    describe("the board's idempotency key; a repeated POST with it returns the first request"),
  ),
);

const FollowUp = Schema.Struct({
  ...messageFields,
  requestKey,
  question: Schema.optional(Schema.String),
});

export type FollowUp = typeof FollowUp.Type;

export const Feedback = Schema.Struct({
  ...messageFields,
  keptObservations: observed("the videos kept on the item and their"),
  requestKey,
  canvas: Schema.optional(
    CanvasRequest.annotate(
      describe(
        "canvas items the user selected (empty: the whole canvas) and the revision they saw",
      ),
    ),
  ),
  shot: Schema.optional(ShotRef),
  creative: Schema.optional(CreativeRequest),
  storyboard: Schema.optional(StoryboardEdit),
  author: Schema.String.pipe(withDefault("you")),
  locale,
  followUps: Schema.optional(Schema.Array(FollowUp.check(rangeIsOrdered))),
  variants: Schema.optional(Variants),
  run: Schema.optional(AgentRun),
  waiting: Schema.optional(
    AgentName.annotate(
      describe("the board's agent takes this request once the ones before it on the item are done"),
    ),
  ),
  model: Schema.optional(ModelName.annotate(describe("the model the waiting request runs on"))),
  effort: Schema.optional(Effort.annotate(describe("the effort the waiting request runs with"))),
  baseline: Schema.optional(
    Schema.String.annotate(
      describe("when work began, if later than the request; media changes after it are this one's"),
    ),
  ),
  answers: Schema.optional(
    Schema.String.annotate(describe("the request whose question from the agent this one answers")),
  ),
  status: Schema.Literals(["open", "resolved"]).pipe(withDefault("open")),
  resolution: Schema.optional(Schema.String),
  resolvedAt: Schema.optional(Schema.String),
  decision: Schema.optional(
    Schema.Literals(["approved", "restored"]).annotate(
      describe("the user's verdict on the result: kept, or rolled back to before"),
    ),
  ),
}).check(rangeIsOrdered);

export type Feedback = typeof Feedback.Type;

/** A new comment or edit request as it arrives from the board, an agent, or a test. */
export const FeedbackInput = Schema.Struct({
  creative: Schema.optional(CreativeRequest),
  storyboard: Schema.optional(StoryboardEdit),
  body: Schema.String,
  revision: Schema.optional(Schema.String),
  author: Schema.optional(Schema.String),
  shot: Schema.optional(ShotRef),
  canvas: Schema.optional(CanvasTarget),
  requestKey,
  ...targetFields,
  attachments,
  pointers,
  locale,
  variants: Schema.optional(
    Schema.Finite.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(MAX_VARIANTS),
    ).annotate(describe("how many versions to make and compare; 1 is a single edit")),
  ),
}).check(
  rangeIsOrdered,
  Schema.makeFilter(
    (input) =>
      (input.storyboard === undefined && !planningOnly(input.creative)) ||
      ((input.creative === undefined || input.storyboard === undefined) &&
        input.media === undefined &&
        input.revision === undefined &&
        input.region === undefined &&
        input.timecode === undefined &&
        (input.variants ?? 1) === 1) ||
      "A storyboard selection cannot include a media target or render variants",
  ),
  Schema.makeFilter(
    (input) =>
      input.shot === undefined ||
      (input.creative === undefined && input.storyboard === undefined) ||
      "A storyboard cut can only point at a video edit",
  ),
  Schema.makeFilter(
    (input) =>
      input.canvas === undefined ||
      (input.shot === undefined &&
        input.media === undefined &&
        input.revision === undefined &&
        input.region === undefined &&
        input.timecode === undefined &&
        (input.variants ?? 1) === 1) ||
      "A canvas selection cannot include a media target, a cut or render variants",
  ),
);

export type FeedbackInput = typeof FeedbackInput.Type;

/** A folder or file on this computer, or a web page, that agents should read for an item. */
export const ItemSource = Schema.Union([
  Schema.Struct({
    path: Schema.String.annotate(describe("absolute, or relative to the workspace")),
  }),
  Schema.Struct({ url: Url.annotate(describe("an http or https page")) }),
]);

export type ItemSource = typeof ItemSource.Type;

/** items/<id>/item.yaml */
export const ItemDoc = Schema.Struct({
  title: Schema.String,
  status: ItemStatus.pipe(withDefault("drafting")),
  format: Schema.optional(Schema.String),
  sources: Schema.Array(ItemSource)
    .annotate(describe("what the user wants agents to read when they work on this item"))
    .pipe(withDefault([])),
  hook: Schema.optional(Schema.String),
  feedback: Schema.Array(Feedback).pipe(withDefault([])),
  sessions: Schema.Record(AgentName, Schema.optional(Schema.String))
    .annotate(
      describe(
        "saved CLI sessions; Claude Code, OpenCode and Antigravity resume their sessions on this item",
      ),
    )
    .pipe(withDefault({})),
  notes: Schema.optional(Schema.String),
  inputs: Schema.optional(
    Schema.Record(Schema.String, Schema.String).annotate(
      describe("the format's inputs as decided for this item, by input id"),
    ),
  ),
  created: Schema.optional(Schema.String),
  updated: Schema.optional(Schema.String),
});

export type ItemDoc = typeof ItemDoc.Type;

/** A partial update to item.yaml from the board or an agent. */
export const ItemPatch = Schema.Struct({
  title: Schema.optionalKey(Schema.String.annotate(describe("the name the board shows"))),
  status: Schema.optionalKey(
    ItemStatus.annotate(
      describe(
        "drafting while an agent works on it, review to hand it to the user; done and archived are the user's to set",
      ),
    ),
  ),
  format: Schema.optionalKey(
    Schema.String.annotate(describe("the id of the format it is made in")),
  ),
  sources: Schema.optionalKey(
    Schema.Array(ItemSource).annotate(describe("replaces the item's whole list")),
  ),
  hook: Schema.optionalKey(
    Schema.String.annotate(describe("what the first seconds of the video say or show")),
  ),
  notes: Schema.optionalKey(
    Schema.String.annotate(
      describe("post copy, caption, CTA, and where music, footage, and fonts came from"),
    ),
  ),
});

export type ItemPatch = typeof ItemPatch.Type;
