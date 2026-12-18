import { Option, Schema } from "effect";

import { Caption, FrameRange, LiveComposition } from "../../../src/core/composition.ts";
import { Outline } from "../../../src/core/creative.ts";
import { MAX_VARIANTS, Region } from "../../../src/core/schema.ts";
import { Concept, Shot } from "../../../src/core/storyboard.ts";
import type { CaptionEdit } from "./caption-edit.ts";
import { SavedSelection } from "./selection-memory.ts";
import type { Target } from "./target.ts";

const seconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const versions = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_VARIANTS }));

const text = Schema.String.check(Schema.isMaxLength(128 * 1024));

const selected = Schema.Struct({
  lost: Schema.optionalKey(Schema.Literal(true)),
  start: Schema.optionalKey(seconds),
  end: Schema.optionalKey(seconds),
  region: Schema.optionalKey(Region),
}).check(
  Schema.makeFilter((t) => t.end === undefined || (t.start !== undefined && t.end > t.start)),
);

const zoom = Schema.Struct({ start: seconds, end: seconds }).check(
  Schema.makeFilter((v) => v.end > v.start),
);

const draft = Schema.Struct({
  revision: Schema.String,
  previous: selected,
  range: FrameRange,
  shot: Schema.optionalKey(Schema.String),
  scope: Schema.optionalKey(FrameRange),
  caption: Schema.Struct({ ...Caption.fields, text }),
  imported: Schema.optionalKey(Schema.Struct({ source: Schema.String, base: LiveComposition })),
});

export type CaptionDraft = typeof draft.Type;

export function saveCaption(edit: CaptionEdit, previous: Target): CaptionDraft {
  const { base, source, shot, scope, range, caption } = edit;

  return {
    revision: edit.awaitingRevision ?? base.revision,
    previous,
    range,
    caption,
    ...(shot !== undefined && { shot }),
    ...(scope !== undefined && { scope }),
    ...(source !== undefined && { imported: { source, base } }),
  };
}

const draftShot = Schema.Struct({ ...Shot.fields, seconds: Schema.Finite, visual: Schema.String });

const draftPlan = Schema.Struct({
  ...Concept.fields,
  title: Schema.String,
  shots: Schema.Array(draftShot).check(Schema.isMinLength(1)),
});

const draftOutline = Schema.Struct({
  ...Outline.fields,
  title: Schema.String,
  hook: Schema.String,
  story: Schema.String,
  cast: Schema.String,
  look: Schema.String,
  script: Schema.String,
});

const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const snapshot = Schema.Struct({
  storyPick: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        index,
        selected: Schema.optionalKey(Schema.Array(index)),
      }),
    ),
  ),
  storyDrafts: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.String, draftPlan]))),
  outlineDrafts: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.String, draftOutline]))),
  id: Schema.NonEmptyString,
  created: Schema.optional(Schema.String),
  time: seconds,
  muted: Schema.Boolean,
  target: selected,
  selection: Schema.optional(SavedSelection),
  loop: Schema.Boolean,
  media: Schema.optional(Schema.String),
  zoom: Schema.optional(zoom),
  tab: Schema.String,
  message: text,
  versions,
  boxMessage: text,
  boxVersions: versions,
  attachments: Schema.Array(Schema.String),
  boxAttachments: Schema.Array(Schema.String),
  history: Schema.Boolean,
  previewId: Schema.optional(Schema.String),
  caption: Schema.optional(draft),
});

export type EditorSnapshot = typeof snapshot.Type;

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      workspace: Schema.String,
      items: Schema.Array(Schema.Unknown),
    }),
  ),
);

const restore = Schema.decodeUnknownOption(snapshot);

export function readSessions(workspace: string, json: string | null) {
  if (!json) return [];
  const saved = decode(json);

  if (Option.isNone(saved) || saved.value.workspace !== workspace) return [];

  return saved.value.items.flatMap((item) => Option.toArray(restore(item)));
}

export function hasDraft(item: EditorSnapshot) {
  return (
    item.caption !== undefined ||
    !!item.message.trim() ||
    !!item.boxMessage.trim() ||
    item.attachments.length > 0 ||
    item.boxAttachments.length > 0
  );
}

export function writeSessions(workspace: string, items: EditorSnapshot[]) {
  const recent = items.slice(-48);
  const drafts = items.slice(0, -48).filter(hasDraft);

  return JSON.stringify({ version: 1, workspace, items: [...drafts, ...recent] });
}
