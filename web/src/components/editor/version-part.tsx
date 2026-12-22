import { useCallback, useEffect, useRef, useState } from "react";

import { secondsAt, type LiveComposition } from "../../../../src/core/composition.ts";
import { NO_REVISION } from "../../../../src/core/itemRevision.ts";
import type {
  PartBlock as CorePartBlock,
  PartItem,
  PartPreview,
} from "../../../../src/core/variantMergeSchema.ts";
import type { Feedback, Variant } from "../../api.ts";
import { useMessages, type Messages } from "../../i18n/index.ts";
import { type EditorSession, useEditorSession } from "../../lib/editor-session.ts";
import { filmStore } from "../../lib/film-store.ts";
import { StaleWrite } from "../../lib/item-store.ts";
import { sendFailed } from "../../lib/notify.ts";
import {
  allSeen,
  knownChoices,
  secondsText,
  sessionMoved,
  stillOwns,
  type SessionSnapshot,
} from "../../lib/version-part.ts";
import { useMergePreviewNotice } from "./preview-banner.tsx";
import type { RequestActions } from "./request-actions.ts";

type Ready = Extract<PartPreview, { status: "ready" }>;

/** The span a merge preview takes, as the parts panel and the banner name it. */
export function previewSpan(t: Messages, preview: Ready): string {
  const fps = preview.film.film.fps;
  const ranges = preview.changes.length > 0 ? preview.changes : [preview.range];

  return ranges
    .map((range) => {
      const start = secondsText(secondsAt(fps, range.from));
      const end = secondsText(secondsAt(fps, range.until));

      return t.versions.part.span(start.text, end.text, start.clock || end.clock);
    })
    .join(", ");
}

type PartReason = CorePartBlock | "nothing";

type PartSide = PartItem["choice"];

interface ResumePoint {
  readonly media: string | undefined;
  readonly time: number;
}

export interface ChoosingPart {
  readonly status: "choosing";
  readonly variant: Variant;
  readonly preview: Ready;
  readonly seenFilm: string | undefined;
  readonly choices: Readonly<Record<string, PartSide>>;
  readonly split: boolean;
  readonly note: "changed" | undefined;
  readonly busy: boolean;
}

export type PartState =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly variantId: string }
  | { readonly status: "blocked"; readonly variantId: string; readonly reason: PartReason }
  | ChoosingPart;

export interface VersionPart {
  readonly state: PartState;
  readonly take: (variant: Variant) => void;
  readonly choose: (id: string, side: PartSide) => void;
  readonly split: () => void;
  readonly apply: () => void;
  readonly cancel: () => void;
  readonly reset: () => void;
}

function defaultChoices(preview: Ready) {
  const choices: Record<string, PartSide> = {};

  for (const item of preview.items) choices[item.id] = item.choice;

  return choices;
}

const snapshotOf = (session: EditorSession): SessionSnapshot => ({
  media: session.get("media"),
  previewId: session.get("previewId"),
  revision: session.composition?.revision,
});

function seenFilmOf(session: EditorSession) {
  const stored = session.item && filmStore(session.item.id).data;
  const doc = stored === undefined ? session.composition : stored;

  return doc === null ? NO_REVISION : doc?.revision;
}

export function useVersionPart(
  feedback: Feedback,
  actions: Pick<RequestActions, "film" | "previewPart" | "applyPart">,
): VersionPart {
  const t = useMessages();
  const session = useEditorSession();
  const [state, setState] = useState<PartState>({ status: "idle" });
  const alive = useRef(true);
  const generation = useRef(0);
  const owned = useRef<LiveComposition | undefined>(undefined);
  const resumeAt = useRef<ResumePoint | undefined>(undefined);
  const loadingSnapshot = useRef<SessionSnapshot | undefined>(undefined);

  const release = useCallback(() => {
    const film = owned.current;

    owned.current = undefined;

    if (stillOwns(film, session.get("mergeFilm"))) session.set("mergeFilm", undefined);
  }, [session]);

  const reset = useCallback(() => {
    loadingSnapshot.current = undefined;
    resumeAt.current = undefined;
    generation.current += 1;
    release();
    setState((prev) => (prev.status === "idle" ? prev : { status: "idle" }));
  }, [release]);

  useEffect(() => {
    alive.current = true;

    const unsubscribe = session.subscribe(() => {
      const pending = loadingSnapshot.current;

      if (pending !== undefined) {
        if (!sessionMoved(pending, snapshotOf(session))) return;

        loadingSnapshot.current = undefined;
        resumeAt.current = undefined;
        generation.current += 1;
        setState((prev) => (prev.status === "loading" ? { status: "idle" } : prev));

        return;
      }

      const film = owned.current;

      if (film === undefined || stillOwns(film, session.get("mergeFilm"))) return;

      resumeAt.current = undefined;
      generation.current += 1;
      owned.current = undefined;
      setState((prev) => (prev.status === "choosing" ? { status: "idle" } : prev));
    });

    return () => {
      alive.current = false;
      loadingSnapshot.current = undefined;
      resumeAt.current = undefined;
      generation.current += 1;
      unsubscribe();
      release();
    };
  }, [release, session]);

  const outcome = [
    feedback.decision ?? "",
    feedback.variants?.picked ?? "",
    feedback.variants?.combined ?? "",
  ].join("|");

  const seenOutcome = useRef(outcome);
  const phase = state.status;

  useEffect(() => {
    if (seenOutcome.current === outcome) return;

    seenOutcome.current = outcome;

    if (phase !== "loading" && phase !== "choosing") return;

    queueMicrotask(() => {
      if (alive.current && seenOutcome.current === outcome) reset();
    });
  }, [outcome, phase, reset]);

  const isCurrent = (turn: number) => alive.current && generation.current === turn;

  const bump = () => {
    generation.current += 1;

    return generation.current;
  };

  const settleIdle = () => {
    loadingSnapshot.current = undefined;
    resumeAt.current = undefined;
    release();
    setState((prev) => (prev.status === "idle" ? prev : { status: "idle" }));
  };

  const toBlocked = (variantId: string, reason: PartReason) => {
    if (!alive.current) return;

    loadingSnapshot.current = undefined;
    resumeAt.current = undefined;
    release();
    setState({ status: "blocked", variantId, reason });
  };

  const enter = (selection: Omit<ChoosingPart, "status" | "busy">, seek = false) => {
    if (!alive.current) return;

    const { preview, choices } = selection;
    const film = preview.film;
    const firstMedia = session.get("media");
    const position = session.player.position;

    loadingSnapshot.current = undefined;
    owned.current = film;
    setState({
      ...selection,
      status: "choosing",
      choices: knownChoices(choices, preview.items),
      busy: false,
    });
    session.set("mergeFilm", film);

    if (seek) {
      if (resumeAt.current === undefined) resumeAt.current = { media: firstMedia, time: position };

      const at = secondsAt(film.film.fps, preview.range.from);

      if (session.get("media") !== firstMedia) session.player.seekOnLoad(at);
      else session.player.seek(at);
    }
  };

  async function runApply(turn: number, trial: ChoosingPart) {
    const options = {
      choices: knownChoices(trial.choices, trial.preview.items),
      split: trial.split,
    };

    try {
      await actions.applyPart(feedback, trial.variant, {
        ...options,
        revision: trial.preview.revision,
        ...(trial.seenFilm !== undefined && { film: trial.seenFilm }),
      });

      if (!isCurrent(turn)) return;

      settleIdle();
    } catch (error) {
      if (!isCurrent(turn)) return;

      if (error instanceof StaleWrite) {
        if (
          error.part === "film" ||
          (trial.seenFilm !== undefined && seenFilmOf(session) !== trial.seenFilm)
        ) {
          settleIdle();

          return;
        }

        setState({ ...trial, busy: false });

        return;
      }

      try {
        const next = await actions.previewPart(feedback, trial.variant, options);

        if (!isCurrent(turn)) return;

        if (next.status === "unavailable") {
          toBlocked(trial.variant.id, next.reason);

          return;
        }

        if (next.revision !== trial.preview.revision) {
          enter({ ...trial, preview: next, seenFilm: seenFilmOf(session), note: "changed" });

          return;
        }

        setState({ ...trial, busy: false });
        sendFailed(error);
      } catch (cause) {
        if (!isCurrent(turn)) return;

        setState({ ...trial, busy: false });
        sendFailed(cause);
      }
    }
  }

  const take = (variant: Variant) => {
    if (state.status === "loading") return;

    if (state.status === "choosing" && state.busy) return;

    const turn = bump();
    const seenFilm = seenFilmOf(session);

    release();
    loadingSnapshot.current = snapshotOf(session);
    setState({ status: "loading", variantId: variant.id });

    void (async () => {
      try {
        const preview = await actions.previewPart(feedback, variant, {});

        if (!isCurrent(turn)) return;

        if (preview.status === "unavailable") {
          toBlocked(variant.id, preview.reason);

          return;
        }

        if (preview.items.length === 0) {
          loadingSnapshot.current = undefined;

          if (preview.taken === 0) {
            toBlocked(variant.id, "nothing");

            return;
          }

          await actions.applyPart(feedback, variant, {
            revision: preview.revision,
            ...(seenFilm !== undefined && { film: seenFilm }),
          });

          if (!isCurrent(turn)) return;

          settleIdle();

          return;
        }

        enter(
          {
            variant,
            preview,
            seenFilm,
            choices: defaultChoices(preview),
            split: false,
            note: undefined,
          },
          true,
        );
      } catch (error) {
        if (!isCurrent(turn)) return;

        settleIdle();

        if (!(error instanceof StaleWrite)) sendFailed(error);
      }
    })();
  };

  const choose = (id: string, side: PartSide) => {
    if (state.status !== "choosing" || state.busy) return;

    const current = state;
    const turn = bump();
    const choices = { ...current.choices, [id]: side };

    setState({ ...current, choices, busy: true });

    void (async () => {
      try {
        const next = await actions.previewPart(feedback, current.variant, {
          choices,
          split: current.split,
        });

        if (!isCurrent(turn)) return;

        if (next.status === "unavailable") {
          toBlocked(current.variant.id, next.reason);

          return;
        }

        enter({ ...current, preview: next, choices });
      } catch (error) {
        if (!isCurrent(turn)) return;

        setState({ ...current, busy: false });
        sendFailed(error);
      }
    })();
  };

  const split = () => {
    if (state.status !== "choosing" || state.busy || state.split) return;

    const current = state;
    const turn = bump();

    setState({ ...current, busy: true });

    void (async () => {
      try {
        const next = await actions.previewPart(feedback, current.variant, {
          choices: current.choices,
          split: true,
        });

        if (!isCurrent(turn)) return;

        if (next.status === "unavailable") {
          toBlocked(current.variant.id, next.reason);

          return;
        }

        const choices = knownChoices(current.choices, next.items);

        if (allSeen(current.preview.items, next.items)) {
          const trial: ChoosingPart = {
            ...current,
            preview: next,
            choices,
            split: true,
            busy: true,
          };

          owned.current = next.film;
          setState(trial);
          session.set("mergeFilm", next.film);
          await runApply(turn, trial);

          return;
        }

        enter({ ...current, preview: next, choices, split: true });
      } catch (error) {
        if (!isCurrent(turn)) return;

        setState({ ...current, busy: false });
        sendFailed(error);
      }
    })();
  };

  const apply = () => {
    if (state.status !== "choosing" || state.busy) return;

    const turn = bump();
    const trial: ChoosingPart = { ...state, busy: true };

    setState(trial);
    void runApply(turn, trial);
  };

  const cancel = () => {
    if (state.status !== "choosing" || state.busy) return;

    const resume = resumeAt.current;

    reset();

    if (resume === undefined) return;

    if (session.get("media") !== resume.media) {
      session.set("media", resume.media);
      session.player.seekOnLoad(resume.time);
    } else session.player.seek(resume.time);
  };

  const banner =
    state.status === "choosing"
      ? {
          label: state.variant.label,
          span: previewSpan(t, state.preview),
          busy: state.busy,
        }
      : undefined;

  useMergePreviewNotice(banner, apply, cancel);

  return { state, take, choose, split, apply, cancel, reset };
}
