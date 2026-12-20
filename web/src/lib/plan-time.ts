import { Option, Schema } from "effect";
import { useMemo, useSyncExternalStore } from "react";

import type { Composition } from "../../../src/core/composition.ts";
import type { HistoryDoc } from "../../../src/core/historySchema.ts";
import { Concept, type Shot } from "../../../src/core/storyboard.ts";
import type { Feedback, ItemDetail } from "../api.ts";
import type { Messages } from "../i18n/index.ts";
import { productionFor } from "./cut-lineage.ts";
import { cutPlaces, type CutPlaces } from "./cut-map.ts";
import { useEditorSession } from "./editor-session.ts";
import { formatTime } from "./time.ts";

const samePlan = Schema.toEquivalence(Concept);

const NOWHERE: CutPlaces = { kind: "none" };

/**
 * The film when `plan` is the plan that made it. No film, or any other plan, maps nowhere, so a
 * planned time never borrows another version's film time.
 */
export function planFilm(
  film: Composition | undefined,
  feedback: readonly Feedback[],
  history: HistoryDoc,
  plan: Concept | undefined,
): Composition | undefined {
  if (film === undefined || plan === undefined) return undefined;

  const made = Option.getOrUndefined(productionFor(feedback, history, film));

  return made !== undefined && samePlan(made.plan, plan) ? film : undefined;
}

/** Where a planned shot plays in the film: one span, pieces in film order, or nowhere. */
export function shotPlaces(film: Composition | undefined, shot: Shot): CutPlaces {
  return film === undefined || shot.id === undefined ? NOWHERE : cutPlaces(film, shot.id);
}

/** The current film, when `plan` is the plan that made it. */
export function usePlanFilm(
  item: Pick<ItemDetail, "doc" | "history"> | undefined,
  plan: Concept | undefined,
): Composition | undefined {
  const session = useEditorSession();
  const revision = useSyncExternalStore(session.subscribe, () => session.composition?.revision);
  const feedback = item?.doc.feedback;
  const history = item?.history;

  return useMemo(
    () =>
      feedback === undefined || history === undefined
        ? undefined
        : planFilm(
            revision === undefined ? undefined : session.composition?.film,
            feedback,
            history,
            plan,
          ),
    // A same-revision reload decodes a new film object; the revision is what identifies the film.
    [session, revision, feedback, history, plan],
  );
}

export interface CutTimeLabels {
  /** The visible planned span, such as `Plan 9–11s`. */
  readonly label: string;
  /** On hover: the film time when the cut is in the video, otherwise the planned time. */
  readonly title: string;
}

/** A cut's planned span and hover title from where it plays in the film, if anywhere. */
export function cutTimeLabels(
  places: CutPlaces,
  start: number,
  end: number,
  t: Messages["story"],
): CutTimeLabels {
  const label = t.planSpan(start, end);

  switch (places.kind) {
    case "none":
      return { label, title: t.planTime };
    case "one":
      return {
        label,
        title: t.filmSpan(formatTime(places.start), formatTime(places.end)),
      };
    case "pieces":
      return {
        label,
        title: places.pieces
          .map((piece) =>
            t.filmPiece(piece.index, piece.count, formatTime(piece.start), formatTime(piece.end)),
          )
          .join("\n"),
      };
  }
}
