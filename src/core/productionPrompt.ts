import { Effect } from "effect";

import { readHistory } from "./historyStore.ts";
import type { Item } from "./items.ts";
import type { Feedback } from "./schema.ts";

/** A rerun of a production that already saved its film finishes that film instead of rebuilding it. */
export const savedFilmLines = Effect.fnUntraced(function* (item: Item, f: Feedback) {
  if (f.creative?.kind !== "produce") return [];

  const history = yield* readHistory(item);

  const saved = history.versions.some(
    (version) =>
      version.feedbackId === f.id && (version.cause === "edit" || version.cause === "original"),
  );

  if (!saved) return [];

  const framed = f.creative.plan?.shots.some((shot) => shot.frame !== undefined) === true;

  return [
    "This production's film is already saved. Read the live film with compose and do not rebuild it. For a requested final MP4, reuse the current master or, if the live revision is unpublished, call render({id, composition: revision, publish: true}) and wait for success before checking the master. Without a requested final, leave drafts unpublished and review edits with a range.",
    framed
      ? "Call check_style_frames with this feedbackId only on the current master, not a review clip. If a new master is needed but not requested, ask first and leave the request open. Open the pairs, fix only what the check reports and repeat the render and check before resolving."
      : "Review it against the plan and fix only what is wrong.",
    "Call resolve_feedback with this feedbackId only after the requested work and all required checks succeed.",
  ];
});
