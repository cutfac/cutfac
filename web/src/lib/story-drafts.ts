import { Option, Schema } from "effect";

import type { StoryTarget } from "./storyboard.ts";

export const MAX_PROMPT_CHARACTERS = 128 * 1024;

export const MAX_PROMPT_DRAFTS = 20;

export function keepPrompt(text: string) {
  return text.length <= MAX_PROMPT_CHARACTERS && text.trim() !== "";
}

export function validDrafts(
  drafts: ReadonlyMap<string, string>,
  previous: ReadonlyMap<string, string> | undefined,
) {
  const kept = new Map<string, string>();

  for (const [key, text] of drafts) {
    const body = text.length > MAX_PROMPT_CHARACTERS ? previous?.get(key) : text;

    if (body && keepPrompt(body)) kept.set(key, body);
  }

  return kept;
}

export function sameDrafts(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>) {
  return left.size === right.size && [...left].every(([key, text]) => right.get(key) === text);
}

export function selectionDraftKey(target: StoryTarget | undefined, items: readonly string[] = []) {
  if (!target) return JSON.stringify(["items", items.toSorted()]);

  const fields = [
    target.shotIds?.toSorted() ?? target.selected,
    target.region,
    target.subjects,
    target.styleFrames,
  ];

  const extra = target.figures?.toSorted() ?? target.variants;
  const key = JSON.stringify(extra === undefined ? fields : [...fields, extra]);

  return items.length === 0 ? key : JSON.stringify([key, items.toSorted()]);
}

const shotFields = [
  Schema.Array(Schema.String),
  Schema.Unknown,
  Schema.Unknown,
  Schema.Unknown,
] as const;

const shotKey = Schema.Union([
  Schema.Tuple(shotFields),
  Schema.Tuple([...shotFields, Schema.Array(Schema.String)]),
  Schema.Tuple([...shotFields, Schema.Int]),
]);

const decodeKey = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      shotKey,
      Schema.Tuple([Schema.fromJsonString(shotKey), Schema.Array(Schema.String)]),
    ]),
  ),
);

export function restoredDraftKey(key: string) {
  const decoded = decodeKey(key);

  if (Option.isNone(decoded)) return key;
  const value = decoded.value;
  const nested = value.length === 2;
  const [ids, ...fields] = nested ? value[0] : value;
  const stable = JSON.stringify([ids.toSorted(), ...fields]);

  return nested ? JSON.stringify([stable, value[1]]) : stable;
}
