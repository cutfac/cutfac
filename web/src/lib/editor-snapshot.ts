import { Option, Schema } from "effect";

import { Caption, FrameRange, LiveComposition } from "../../../src/core/composition.ts";
import { DraftPlan, DraftOutline } from "../../../src/core/planning.ts";
import { videoId } from "../../../src/core/sceneSchema.ts";
import { MAX_VARIANTS } from "../../../src/core/schema.ts";
import { ShotRef } from "../../../src/core/shotRef.ts";
import { StorySelection } from "../../../src/core/storyboard.ts";
import type { CaptionEdit } from "./caption-edit.ts";
import { tabRouteFits } from "./editor-tabs.ts";
import { SavedSelection, selected } from "./selection-memory.ts";
import type { Target } from "./target.ts";

const seconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const versions = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_VARIANTS }));

const text = Schema.String.check(Schema.isMaxLength(128 * 1024));

const zoom = Schema.Struct({ start: seconds, end: seconds }).check(
  Schema.makeFilter((v) => v.end > v.start),
);

const cut = Schema.Struct({
  ...ShotRef.fields,
  start: seconds,
  end: seconds,
}).check(Schema.makeFilter((v) => v.end > v.start));

const target = Schema.Struct({
  ...selected.fields,
  cut: Schema.optionalKey(cut),
}).check(
  Schema.makeFilter((t) => t.end === undefined || (t.start !== undefined && t.end > t.start)),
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

const savedRequest = Schema.Struct({ text, target: StorySelection });

export type StoryRequest = typeof savedRequest.Type;

export function planningSnapshot(fields: {
  storyRequests: ReadonlyMap<string, StoryRequest>;
  draftTokens: ReadonlyMap<string, string | null>;
  storyPick: EditorSnapshot["storyPick"];
  storyDrafts: ReadonlyMap<string, typeof DraftPlan.Type>;
  outlineDrafts: ReadonlyMap<string, typeof DraftOutline.Type>;
}) {
  return {
    ...(fields.storyRequests.size && { storyRequests: [...fields.storyRequests] }),
    ...(fields.draftTokens.size && { draftTokens: [...fields.draftTokens] }),
    ...(fields.storyPick !== undefined && { storyPick: fields.storyPick }),
    ...(fields.storyDrafts.size && { storyDrafts: [...fields.storyDrafts] }),
    ...(fields.outlineDrafts.size && { outlineDrafts: [...fields.outlineDrafts] }),
  };
}

const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const snapshot = Schema.Struct({
  storyRequests: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.String, savedRequest]))),
  draftTokens: Schema.optionalKey(
    Schema.Array(Schema.Tuple([Schema.String, Schema.NullOr(Schema.String)])),
  ),
  storyPick: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        index,
        selected: Schema.optionalKey(Schema.Array(index)),
        version: Schema.optionalKey(Schema.NonEmptyString),
        back: Schema.optionalKey(
          Schema.Struct({
            id: Schema.String,
            index,
            version: Schema.optionalKey(Schema.NonEmptyString),
          }),
        ),
      }),
    ),
  ),
  storyDrafts: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.String, DraftPlan]))),
  outlineDrafts: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.String, DraftOutline]))),
  id: Schema.NonEmptyString,
  created: Schema.optional(Schema.String),
  time: seconds,
  muted: Schema.Boolean,
  target,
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
      tabs: Schema.optional(Schema.Array(Schema.String)),
      routes: Schema.optional(Schema.Array(Schema.Tuple([Schema.String, Schema.String]))),
    }),
  ),
);

const restore = Schema.decodeUnknownOption(snapshot);

const readEnvelope = (workspace: string, json: string | null) => {
  if (!json) return Option.none();
  const saved = decode(json);

  return Option.isSome(saved) && saved.value.workspace === workspace ? saved : Option.none();
};

export function readSessions(workspace: string, json: string | null) {
  const saved = readEnvelope(workspace, json);

  return Option.isNone(saved)
    ? []
    : saved.value.items.flatMap((item) => Option.toArray(restore(item)));
}

export function readTabs(workspace: string, json: string | null): ReadonlyArray<string> {
  const saved = readEnvelope(workspace, json);

  return Option.isNone(saved) ? [] : (saved.value.tabs ?? []);
}

export function readTabRoutes(
  workspace: string,
  json: string | null,
): ReadonlyArray<readonly [string, string]> {
  const saved = readEnvelope(workspace, json);

  if (Option.isNone(saved)) return [];
  const open = new Set((saved.value.tabs ?? []).map(videoId));

  return (saved.value.routes ?? [])
    .map(([id, route]): readonly [string, string] => [videoId(id), route])
    .filter(([id, route]) => open.has(id) && tabRouteFits(id, route));
}

export function hasDraft(item: EditorSnapshot) {
  return (
    !!item.storyRequests?.length ||
    !!item.storyDrafts?.length ||
    !!item.outlineDrafts?.length ||
    item.caption !== undefined ||
    !!item.message.trim() ||
    !!item.boxMessage.trim() ||
    item.attachments.length > 0 ||
    item.boxAttachments.length > 0
  );
}

export function writeSessions(
  workspace: string,
  items: EditorSnapshot[],
  tabs: ReadonlyArray<string> = [],
  routes: ReadonlyArray<readonly [string, string]> = [],
) {
  const open = new Set(tabs);

  const kept = items.filter(
    (item, at) => at >= items.length - 48 || hasDraft(item) || open.has(videoId(item.id)),
  );

  const savedRoutes = routes.filter(([id, route]) => open.has(id) && tabRouteFits(id, route));

  return JSON.stringify({
    version: 1,
    workspace,
    items: kept,
    tabs,
    ...(savedRoutes.length > 0 && { routes: savedRoutes }),
  });
}
