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
    framed
      ? "This production's film is already saved. Read the live film with compose and do not rebuild it. Call check_style_frames with this feedbackId, open its pairs, fix only what it reports, then call resolve_feedback with this feedbackId."
      : "This production's film is already saved. Read the live film with compose and do not rebuild it. Review it against the plan, fix only what is wrong, then call resolve_feedback with this feedbackId.",
  ];
});
