import type { PlanVersion } from "../../../../src/core/planning.ts";
import type { ItemDetail } from "../../api.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import type { StoryPick } from "../../lib/storyboard.ts";
import { BLANK_CANVAS_PICK, type CreativePage } from "./creative-page.ts";

export const versionPick = (version: PlanVersion): StoryPick => ({
  id: version.feedbackId,
  index: version.index,
  version: version.id,
});

/** The version a production checkpointed from the submitted draft, which its row now shows. */
export function checkpointed(next: ItemDetail, id: string, submitted: string | undefined) {
  const base = next.doc.feedback.find((entry) => entry.id === id)?.creative?.base;

  if (submitted === undefined || base === undefined || base === submitted) return undefined;
  const version = next.planning?.versions.find((entry) => entry.id === base);

  return version?.parent === submitted ? version : undefined;
}

/**
 * The pick that keeps showing `page`: its version, or, while its request has none yet, the request,
 * so the result still lands on it.
 */
export const pageSelection = ({
  version,
  feedback,
}: Pick<CreativePage, "version" | "feedback">): StoryPick =>
  version ? versionPick(version) : feedback ? { id: feedback.id, index: 0 } : BLANK_CANVAS_PICK;

/** Pins the page an implicit pick shows, for the user rather than by them, as detaching does. */
export function pinPage(session: EditorSession, page: CreativePage) {
  session.follow({ ...pageSelection(page), pinned: true });
}

/** Whether the pick now is a pin, standing in for the implicit pick rather than chosen. */
export const pinned = (session: Pick<EditorSession, "get">): boolean =>
  session.get("storyPick")?.pinned === true;
