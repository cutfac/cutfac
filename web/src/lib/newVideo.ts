import { Array, Option, Schema } from "effect";

import type { ItemPointer } from "../../../src/core/schema.ts";
import { linksIn } from "../../../src/core/videoLinks.ts";
import { addPointers } from "./pointer-draft.ts";
import { releaseParts } from "./pointer-frames.ts";

/** Longest title taken from what the user wrote, before it is cut at a word. */
const MAX_TITLE = 40;

/**
 * A provisional title from what the user wrote: its first line without links, cut at a word past
 * {@link MAX_TITLE} characters. None when there is nothing but links. The agent gives the item a
 * fitting title once it knows what the video is.
 */
export function draftTitle(text: string): Option.Option<string> {
  const plain = linksIn(text).reduce((rest, link) => rest.split(link).join(" "), text);

  const line = Array.findFirst(
    plain.split("\n").map((part) => part.replace(/\s+/g, " ").trim()),
    (part) => part !== "",
  );

  return Option.map(line, (first) => {
    if (first.length <= MAX_TITLE) return first;

    const cut = first.slice(0, MAX_TITLE);
    const space = cut.lastIndexOf(" ");
    const word = space > MAX_TITLE / 2 ? cut.slice(0, space) : cut;

    return `${word.replace(/[\s,.;:!?·-]+$/u, "")}…`;
  });
}

export interface NewVideoDraft {
  readonly body?: string;
  readonly pointers?: ReadonlyArray<ItemPointer>;
}

const draftListeners = new Set<(draft: NewVideoDraft) => void>();

let held: NewVideoDraft = {};

/**
 * Leave `draft` in the new video's composer, as a `cutfac://new` link does, for the user to send.
 * Parts it can't take, or that a new link replaces, let go of their frames.
 */
export function holdDraft(draft: string | NewVideoDraft): void {
  const incoming = Schema.is(Schema.String)(draft) ? { body: draft } : draft;
  const previous: NewVideoDraft = incoming.body === undefined ? held : {};

  const update = incoming.pointers
    ? {
        ...previous,
        ...incoming,
        pointers: addPointers(previous.pointers ?? [], incoming.pointers),
      }
    : incoming;

  releaseParts([...(held.pointers ?? []), ...(incoming.pointers ?? [])], update.pointers);

  if (draftListeners.size === 0) held = update;
  else for (const listener of draftListeners) listener(update);
}

export function clearHeldPointers() {
  releaseParts(held.pointers ?? []);
  held = held.body === undefined ? {} : { body: held.body };
}

/** What waits in the new video's composer, if anything. */
export function heldDraft(): NewVideoDraft {
  return held;
}

/** Take what waits, and what comes later while `listener` is subscribed. Returns an unsubscribe. */
export function takeDrafts(listener: (draft: NewVideoDraft) => void): () => void {
  held = {};
  draftListeners.add(listener);

  return () => void draftListeners.delete(listener);
}
