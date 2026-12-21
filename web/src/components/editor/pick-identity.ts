import type { PlanVersion } from "../../../../src/core/planning.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import type { StoryPick } from "../../lib/storyboard.ts";
import type { CreativePage } from "./creative-page.ts";

type Shown = StoryPick | null | undefined;

export const versionPick = (version: PlanVersion): StoryPick => ({
  id: version.feedbackId,
  index: version.index,
  version: version.id,
});

/**
 * The pick that keeps showing `page`: its version, or, while its request has none yet, the request,
 * so the result still lands on it.
 */
export const pageSelection = ({
  version,
  feedback,
}: Pick<CreativePage, "version" | "feedback">): StoryPick =>
  version ? versionPick(version) : { id: feedback.id, index: 0 };

/** Pins the page an implicit pick shows, for the user rather than by them, as detaching does. */
export function pinPage(session: Pick<EditorSession, "set">, page: CreativePage) {
  session.set("storyPick", { ...pageSelection(page), pinned: true });
}

/** Whether `pick` stands in for the implicit pick: none at all, or a pin. */
const implicit = (pick: Shown) => pick === undefined || pick?.pinned === true;

/** Where the user was when some work began. */
export interface Navigation {
  readonly pick: Shown;
}

export const navigation = (session: Pick<EditorSession, "get">): Navigation => ({
  pick: session.get("storyPick"),
});

/** Whether the pick now is a pin, standing in for the implicit pick rather than chosen. */
export const pinned = (session: Pick<EditorSession, "get">): boolean =>
  session.get("storyPick")?.pinned === true;

/** Whether the user is still where `at` found them: the same pick, or only implicit ones since. */
export function stillAt(session: Pick<EditorSession, "get">, at: Navigation): boolean {
  const now = session.get("storyPick");

  return now === at.pick || (implicit(at.pick) && implicit(now));
}
