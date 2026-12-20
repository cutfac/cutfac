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
import {
  keepPrompt,
  MAX_PROMPT_DRAFTS,
  MAX_PROMPT_CHARACTERS,
  restoredDraftKey,
  selectionDraftKey,
} from "./story-machine.ts";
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

const savedRequest = Schema.Struct({
  text: Schema.String,
  target: Schema.optionalKey(StorySelection),
  items: Schema.optionalKey(Schema.Array(Schema.String)),
});

export type StoryRequest = typeof savedRequest.Type;

export type PromptDraft = readonly [page: string, key: string, text: string];

export type AcceptedPrompt = Pick<EditorSnapshot, "id" | "created"> & {
  readonly attachments?: readonly string[];
  readonly prompt?: PromptDraft;
};

function overflow<A>(values: readonly A[], limit: number, open: (value: A) => boolean) {
  if (values.length <= limit) return new Set<A>();
  const oldestFirst = values.toSorted((a, b) => Number(open(a)) - Number(open(b)));

  return new Set(oldestFirst.slice(0, -limit));
}

function isOpen(requests: ReadonlyMap<string, StoryRequest>, [page, key]: PromptDraft) {
  const request = requests.get(page);

  return request !== undefined && selectionDraftKey(request.target, request.items) === key;
}

export function limitPromptDrafts(
  entries: PromptDraft[],
  requests: ReadonlyMap<string, StoryRequest>,
) {
  if (entries.length <= MAX_PROMPT_DRAFTS) return entries;
  const dropped = overflow(entries, MAX_PROMPT_DRAFTS, (entry) => isOpen(requests, entry));

  return entries.filter((entry) => !dropped.has(entry));
}

export function promptPages(entries: readonly PromptDraft[]) {
  const pages = new Map<string, Map<string, string>>();

  for (const [page, key, body] of entries) {
    const drafts = pages.get(page) ?? new Map<string, string>();

    drafts.set(key, body);
    pages.set(page, drafts);
  }

  return pages;
}

function orderedPrompts(item: EditorSnapshot) {
  const saved: PromptDraft[] = [];

  for (const [page, drafts] of item.storyPromptDrafts ?? []) {
    for (const [key, body] of drafts) {
      if (keepPrompt(body)) saved.push([page, key, body]);
    }
  }

  if (item.storyPromptOrder) {
    const order = new Map(item.storyPromptOrder.map((pair, at) => [JSON.stringify(pair), at]));
    const rank = ([page, key]: PromptDraft) => order.get(JSON.stringify([page, key])) ?? -1;

    saved.sort((a, b) => rank(a) - rank(b));
  }

  const latest = new Map<string, { original: string; texts: Set<string> }>();
  const entries: PromptDraft[] = [];

  for (const [page, oldKey, body] of saved.toReversed()) {
    const key = restoredDraftKey(oldKey);
    const id = JSON.stringify([page, key]);
    const newer = latest.get(id);

    if (!newer) {
      latest.set(id, { original: oldKey, texts: new Set([body]) });
      entries.push([page, key, body]);
    } else if (!newer.texts.has(body)) {
      newer.texts.add(body);
      entries.push([page, oldKey === key ? newer.original : oldKey, body]);
    }
  }

  return entries.toReversed();
}

export function savedPrompts(item: EditorSnapshot) {
  const entries = orderedPrompts(item);
  const requests = new Map(item.storyRequests);

  // Older sessions kept the open text separately, sometimes alongside an outdated draft.
  for (const [page, request] of requests) {
    if (request.text.length > MAX_PROMPT_CHARACTERS) continue;
    const key = selectionDraftKey(request.target, request.items);
    const at = entries.findIndex(([base, id]) => base === page && id === key);

    if (
      entries.some(
        ([base, id, body]) =>
          base === page && body === request.text && (id === key || restoredDraftKey(id) === key),
      )
    )
      continue;

    if (at >= 0) entries.splice(at, 1);

    if ((request.target || request.items?.length) && keepPrompt(request.text))
      entries.push([page, key, request.text]);
  }

  return limitPromptDrafts(entries, requests);
}

export function retainedRequests(
  requests: ReadonlyMap<string, StoryRequest>,
  pages: ReadonlyMap<string, ReadonlyMap<string, string>>,
) {
  const kept = new Map<string, StoryRequest>();

  for (const [page, request] of requests) {
    if (!keepPrompt(request.text)) continue;
    const body = pages.get(page)?.get(selectionDraftKey(request.target, request.items));

    if (body !== undefined)
      kept.set(page, body === request.text ? request : { ...request, text: body });
  }

  return kept;
}

function promptSnapshot(
  pages: ReadonlyMap<string, ReadonlyMap<string, string>>,
  requests: ReadonlyMap<string, StoryRequest>,
  history: readonly PromptDraft[],
  waiting: ReadonlyMap<string, string>,
) {
  const pending = [...waiting].filter(([page, key]) => pages.get(page)?.has(key));

  return {
    ...(pending.length && { storyWaiting: pending }),
    ...(requests.size && { storyRequests: [...requests] }),
    ...(history.length && { storyPromptOrder: history.map(([page, key]) => [page, key] as const) }),
    ...(pages.size && {
      storyPromptDrafts: [...pages].map(([page, drafts]) => [page, [...drafts]] as const),
    }),
  };
}

export function planningSnapshot(
  fields: {
    storyRequests: ReadonlyMap<string, StoryRequest>;
    storyPromptDrafts: ReadonlyMap<string, ReadonlyMap<string, string>>;
    draftTokens: ReadonlyMap<string, string | null>;
    storyPick: EditorSnapshot["storyPick"];
    storyDrafts: ReadonlyMap<string, typeof DraftPlan.Type>;
    outlineDrafts: ReadonlyMap<string, typeof DraftOutline.Type>;
  },
  history: readonly PromptDraft[] = [],
  waiting: ReadonlyMap<string, string> = new Map(),
) {
  return {
    ...promptSnapshot(fields.storyPromptDrafts, fields.storyRequests, history, waiting),
    ...(fields.draftTokens.size && { draftTokens: [...fields.draftTokens] }),
    ...(fields.storyPick !== undefined && { storyPick: fields.storyPick }),
    ...(fields.storyDrafts.size && { storyDrafts: [...fields.storyDrafts] }),
    ...(fields.outlineDrafts.size && { outlineDrafts: [...fields.outlineDrafts] }),
  };
}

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

export function withoutAcceptedPrompt(item: EditorSnapshot, sent: AcceptedPrompt) {
  if (item.id !== sent.id || item.created !== sent.created) return item;
  const attachments = remainingAttachments(item.attachments, sent.attachments);
  const view = attachments === item.attachments ? item : { ...item, attachments };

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
    item.boxAttachments.length > 0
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

export function writeSessions(
  workspace: string,
  items: EditorSnapshot[],
  tabs: ReadonlyArray<string> = [],
  routes: ReadonlyArray<readonly [string, string]> = [],
) {
  const open = new Set(tabs);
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
    ...(savedRoutes.length > 0 && { routes: savedRoutes }),
  };

  const json = JSON.stringify(envelope);

  if (json.length <= MAX_SESSION_LENGTH) return json;

  // Desktop IPC limits the entire envelope, including JSON escaping and other editor state.
  trimPromptsToFit(kept, json.length - MAX_SESSION_LENGTH);

  return JSON.stringify(envelope);
}
