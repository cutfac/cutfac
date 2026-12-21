import { Effect, Schema } from "effect";

import { type ItemPart, StaleRevision } from "./errors.ts";

export const NO_REVISION = "none";

export const IfMatch = Schema.Struct({
  owner: Schema.String,
  item: Schema.optionalKey(Schema.String),
  planning: Schema.optionalKey(Schema.String),
  history: Schema.optionalKey(Schema.String),
  kept: Schema.optionalKey(Schema.String),
  film: Schema.optionalKey(Schema.String),
  style: Schema.optionalKey(Schema.String),
});

export type IfMatch = typeof IfMatch.Type;

/** Full SHA-256 hex of the exact text read or written, as `sha256` in crypto.ts gives it. */
export const textRevision = (text: string): Effect.Effect<string> =>
  Effect.sync(() => new Bun.CryptoHasher("sha256").update(text).digest("hex"));

/** Which incarnation of an id an item is: when it was made; "" for items from before that. */
export const ownerOf = (item: { readonly doc: { readonly created?: string | undefined } }) =>
  item.doc.created ?? "";

/** The planning token while planning.json is absent and the book is derived from feedback. */
export const derivedPlanning = (itemRevision: string) => `derived:${itemRevision}`;

const STALE: Record<ItemPart, string> = {
  owner: "This video was replaced by another with the same name.",
  item: "This video's details changed since they were read. Read them again and retry.",
  planning: "The plan changed since it was read. Read it again and retry.",
  history: "This video's history changed since it was read. Read it again and retry.",
  kept: "The kept references changed since they were read. Read them again and retry.",
  film: "The composition changed. Read it again before saving.",
  style: "The style check changed since it was read. Read it again and retry.",
};

export const staleRevision = (part: ItemPart, current: string) =>
  new StaleRevision({ message: STALE[part], part, current });

/** Fails when ifMatch is given and its owner, or its token for `part`, differs from what is on disk. */
export const checkMatch = (
  ifMatch: IfMatch | undefined,
  part: ItemPart,
  owner: string,
  current: string,
): Effect.Effect<void, StaleRevision> => {
  if (ifMatch === undefined) return Effect.void;

  if (ifMatch.owner !== owner) return Effect.fail(staleRevision("owner", owner));
  const expected = part === "owner" ? undefined : ifMatch[part];

  return expected === undefined || expected === current
    ? Effect.void
    : Effect.fail(staleRevision(part, current));
};

export const checkOwner = (ifMatch: IfMatch | undefined, owner: string) =>
  checkMatch(ifMatch, "owner", owner, owner);
