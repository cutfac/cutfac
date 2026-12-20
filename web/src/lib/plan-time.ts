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

const tenthsOf = (seconds: number): number =>
  Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 10)) : 0;

/** A plan time in clock form: whole seconds as `0:03`, fractional as `0:02.5`. */
function planClock(seconds: number): string {
  const tenths = tenthsOf(seconds);
  const whole = Math.floor(tenths / 10);
  const fraction = tenths % 10;

  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}${fraction === 0 ? "" : `.${fraction}`}`;
}

export interface PlanTimeLabels {
  /** Length first, then the planned span: `3s · plan 0:00–0:03`. */
  readonly label: string;
  /** The span without the word plan, for narrow spots: `3s · 0:00–0:03`. */
  readonly compact: string;
}

/** A cut's planned length and clock span in the plan's own time. */
export function planTimeLabels(start: number, end: number, t: Messages["story"]): PlanTimeLabels {
  const seconds = (tenthsOf(end) - tenthsOf(start)) / 10;
  const from = planClock(start);
  const to = planClock(end);

  return { label: t.planSpan(seconds, from, to), compact: t.planRange(seconds, from, to) };
}

export interface CutTimeLabels {
  /** The visible planned span, such as `3s · plan 0:00–0:03`. */
  readonly label: string;
  /** The planned span without the word plan, such as `3s · 0:00–0:03`. */
  readonly compact: string;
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
  const planned = planTimeLabels(start, end, t);

  switch (places.kind) {
    case "none":
      return { ...planned, title: t.planTime };
    case "one":
      return {
        ...planned,
        title: t.filmSpan(formatTime(places.start), formatTime(places.end)),
      };
    case "pieces":
      return {
        ...planned,
        title: places.pieces
          .map((piece) =>
            t.filmPiece(piece.index, piece.count, formatTime(piece.start), formatTime(piece.end)),
          )
          .join("\n"),
      };
  }
}
