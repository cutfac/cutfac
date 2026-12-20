import { Schema } from "effect";

import type { DraftOutline, DraftPlan } from "../../../src/core/planning.ts";
import { StorySelection } from "../../../src/core/storyboard.ts";
import type { EditorSnapshot } from "./editor-snapshot.ts";
import {
  keepPrompt,
  MAX_PROMPT_DRAFTS,
  MAX_PROMPT_CHARACTERS,
  restoredDraftKey,
  selectionDraftKey,
} from "./story-machine.ts";

export const savedRequest = Schema.Struct({
  text: Schema.String,
  target: Schema.optionalKey(StorySelection),
  items: Schema.optionalKey(Schema.Array(Schema.String)),
});

export type StoryRequest = typeof savedRequest.Type;

export type PromptDraft = readonly [page: string, key: string, text: string];

type SavedPrompts = Pick<
  EditorSnapshot,
  "storyPromptDrafts" | "storyPromptOrder" | "storyRequests"
>;

export function overflow<A>(values: readonly A[], limit: number, open: (value: A) => boolean) {
  if (values.length <= limit) return new Set<A>();
  const oldestFirst = values.toSorted((a, b) => Number(open(a)) - Number(open(b)));

  return new Set(oldestFirst.slice(0, -limit));
}

export function isOpen(requests: ReadonlyMap<string, StoryRequest>, [page, key]: PromptDraft) {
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

function orderedPrompts(item: SavedPrompts) {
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

export function savedPrompts(item: SavedPrompts) {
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

export function promptSnapshot(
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
