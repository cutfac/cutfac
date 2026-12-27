import { Option, Schema } from "effect";

import { Caption, FrameRange, LiveComposition } from "../../../src/core/composition.ts";
import { DraftPlan, DraftOutline } from "../../../src/core/planning.ts";
import { videoId } from "../../../src/core/sceneSchema.ts";
import { ShotRef } from "../../../src/core/shotRef.ts";
import { MAX_VARIANTS } from "../../../src/core/variantSchema.ts";
import type { CaptionEdit } from "./caption-edit.ts";
import {
  isOpen,
  overflow,
  promptPages,
  promptSnapshot,
  retainedRequests,
  savedPrompts,
  savedRequest,
  type PromptDraft,
} from "./editor-prompt-snapshot.ts";
import { tabRouteFits } from "./editor-tabs.ts";
import {
  DraftPointer,
  remainingPointers,
  storedDraft,
  type PointerDraft,
} from "./pointer-draft.ts";
import { SavedSelection, selected } from "./selection-memory.ts";
import { MAX_PROMPT_CHARACTERS, restoredDraftKey } from "./story-machine.ts";
import type { Target } from "./target.ts";

const seconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const versions = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_VARIANTS }));

const text = Schema.String.check(Schema.isMaxLength(MAX_PROMPT_CHARACTERS));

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

export type AcceptedPrompt = Pick<EditorSnapshot, "id" | "created"> & {
  readonly attachments?: readonly string[];
  readonly pointerTokens?: readonly string[];
  readonly prompt?: PromptDraft;
};

const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const snapshot = Schema.Struct({
  storyRequests: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.String, savedRequest]))),
  storyPromptOrder: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.String, Schema.String]))),
  storyWaiting: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.String, Schema.String]))),
  storyPromptDrafts: Schema.optionalKey(
    Schema.Array(
      Schema.Tuple([Schema.String, Schema.Array(Schema.Tuple([Schema.String, Schema.String]))]),
    ),
  ),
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
        pinned: Schema.optionalKey(Schema.Literal(true)),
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
  pointers: Schema.optionalKey(Schema.Array(DraftPointer)),
  history: Schema.Boolean,
  previewId: Schema.optional(Schema.String),
  caption: Schema.optional(draft),
});

export type EditorSnapshot = typeof snapshot.Type;

export function withoutPrompts(item: EditorSnapshot): EditorSnapshot {
  const {
    storyPromptDrafts: _,
    storyRequests: _requests,
    storyPromptOrder: _order,
    storyWaiting: _waiting,
    ...rest
  } = item;

  return rest;
}

function withPrompts(item: EditorSnapshot, entries: readonly PromptDraft[]): EditorSnapshot {
  const pages = promptPages(entries);
  const requests = retainedRequests(new Map(item.storyRequests), pages);

  return {
    ...withoutPrompts(item),
    ...promptSnapshot(pages, requests, entries, new Map(item.storyWaiting)),
  };
}

export function remainingAttachments(current: readonly string[], sent: readonly string[] = []) {
  return current.some((path) => sent.includes(path))
    ? current.filter((path) => !sent.includes(path))
    : current;
}

function withPointers(item: EditorSnapshot, pointers: PointerDraft): EditorSnapshot {
  const { pointers: _, ...rest } = item;

  return pointers.length > 0 ? { ...rest, pointers } : rest;
}

export function withoutAcceptedPrompt(item: EditorSnapshot, sent: AcceptedPrompt) {
  if (item.id !== sent.id || item.created !== sent.created) return item;
  const attachments = remainingAttachments(item.attachments, sent.attachments);
  const pointers = item.pointers && remainingPointers(item.pointers, sent.pointerTokens);

  const view =
    attachments === item.attachments && pointers === item.pointers
      ? item
      : withPointers({ ...item, attachments }, pointers ?? []);

  if (!sent.prompt) return view;
  const [page, key, submitted] = sent.prompt;
  const entries = savedPrompts(view);

  const kept = entries.filter(
    ([base, id, body]) => base !== page || body !== submitted || restoredDraftKey(id) !== key,
  );

  return kept.length === entries.length ? view : withPrompts(view, kept);
}

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      workspace: Schema.String,
      items: Schema.Array(Schema.Unknown),
      tabs: Schema.optional(Schema.Array(Schema.String)),
      recent: Schema.optional(Schema.Array(Schema.String)),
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

  if (Option.isNone(saved)) return [];

  return saved.value.items.flatMap((item) => {
    const decoded = restore(item);

    if (Option.isNone(decoded)) return [];
    const view = decoded.value;

    return [
      view.storyPromptDrafts || view.storyRequests ? withPrompts(view, savedPrompts(view)) : view,
    ];
  });
}

export function readTabs(workspace: string, json: string | null): ReadonlyArray<string> {
  const saved = readEnvelope(workspace, json);

  return Option.isNone(saved) ? [] : (saved.value.tabs ?? []);
}

export function readRecentTabs(workspace: string, json: string | null): readonly string[] {
  const saved = readEnvelope(workspace, json);

  return Option.isSome(saved) ? (saved.value.recent ?? []) : [];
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
    !!item.storyPromptDrafts?.length ||
    !!item.storyDrafts?.length ||
    !!item.outlineDrafts?.length ||
    item.caption !== undefined ||
    !!item.message.trim() ||
    !!item.boxMessage.trim() ||
    item.attachments.length > 0 ||
    item.boxAttachments.length > 0 ||
    !!item.pointers?.length
  );
}

const MAX_RECENT_ITEMS = 48;

const MAX_SESSION_LENGTH = 2 * 1024 * 1024;

export function promptOverflow(items: readonly EditorSnapshot[]) {
  const prompts = items.filter(
    (item) => item.storyPromptDrafts?.length || item.storyRequests?.length,
  );

  return overflow(prompts, MAX_RECENT_ITEMS, (item) => !!item.storyRequests?.length);
}

function trimPromptsToFit(items: EditorSnapshot[], excess: number) {
  for (const open of [false, true]) {
    for (const [at, item] of items.entries()) {
      if (!item.storyPromptDrafts && !item.storyRequests) continue;
      const entries = savedPrompts(item);
      const requests = new Map(item.storyRequests);
      const candidates = entries.filter((entry) => isOpen(requests, entry) === open);

      if (!candidates.length) continue;
      const available = JSON.stringify(item).length - excess;
      const minimum = available <= 0 ? candidates.length : 1;

      for (let count = minimum; count <= candidates.length; count++) {
        const removed = new Set(candidates.slice(0, count));

        const next = withPrompts(
          item,
          entries.filter((candidate) => !removed.has(candidate)),
        );

        items[at] = next;
        excess = JSON.stringify(next).length - available;

        if (excess <= 0) return;
      }
    }
  }
}

/** `item` as it is written, its attachments as storage keeps them. */
const stored = (item: EditorSnapshot): EditorSnapshot =>
  item.pointers ? withPointers(item, storedDraft(item.pointers)) : item;

export function writeSessions(
  workspace: string,
  snapshots: EditorSnapshot[],
  tabs: ReadonlyArray<string> = [],
  routes: ReadonlyArray<readonly [string, string]> = [],
  recent: readonly string[] = [],
) {
  const open = new Set(tabs);
  const items = snapshots.map(stored);
  const dropped = promptOverflow(items);
  const kept: EditorSnapshot[] = [];

  for (const [at, item] of items.entries()) {
    const view = dropped.has(item) ? withoutPrompts(item) : item;

    if (at >= items.length - MAX_RECENT_ITEMS || hasDraft(view) || open.has(videoId(item.id)))
      kept.push(view);
  }

  const savedRoutes = routes.filter(([id, route]) => open.has(id) && tabRouteFits(id, route));

  const envelope = {
    version: 1,
    workspace,
    items: kept,
    tabs,
    ...(recent.length > 0 && { recent }),
    ...(savedRoutes.length > 0 && { routes: savedRoutes }),
  };

  const json = JSON.stringify(envelope);

  if (json.length <= MAX_SESSION_LENGTH) return json;

  // Desktop IPC limits the entire envelope, including JSON escaping and other editor state.
  trimPromptsToFit(kept, json.length - MAX_SESSION_LENGTH);

  return JSON.stringify(envelope);
}
