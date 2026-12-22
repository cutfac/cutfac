import { Option, Schema } from "effect";

import { Outline, Pitch } from "../../../../src/core/creative.ts";
import type { Planning } from "../../../../src/core/planning.ts";
import { canvasOf, type PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import type { AgentChoice, ItemDetail, ModelSettings } from "../../api.ts";
import type { Messages } from "../../i18n/index.ts";
import { chatAction, initialStage } from "../../lib/creative.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import { itemStore } from "../../lib/item-store.ts";
import { bookOf } from "../../lib/planning-lane.ts";
import {
  notePlanningAccepted,
  notePlanningFlushed,
  startPlanningSend,
} from "../../lib/planning-timing.ts";
import { pointerTokens, requestPointers, type PointerDraft } from "../../lib/pointer-draft.ts";
import { pinFrames } from "../../lib/pointer-frames.ts";
import type { OnRun } from "../../lib/run.ts";
import { selectionDraftKey, type StorySelection } from "../../lib/story-machine.ts";
import {
  followShots,
  type Concept,
  type StoryPick,
  type StoryTarget,
  type StoryboardEdit,
} from "../../lib/storyboard.ts";
import { filterCanvasIds, rowPlan, type Payload } from "./canvas-data.ts";
import {
  BLANK_CANVAS_PICK,
  sameBlankSelection,
  type BoardPage,
  type CreativePage,
} from "./creative-page.ts";
import { landResult } from "./open-editor.ts";
import { checkpointed, pageSelection, pinned, versionPick } from "./pick-identity.ts";
import {
  sameSelectedShots,
  sameShownBoard,
  samePlan,
  selectionChanged,
  type ShownBoard,
} from "./planning-selection.ts";
import { sendRequest } from "./request-send.ts";

export interface PlanningRequestDeps {
  readonly page: CreativePage;
  readonly item: ItemDetail;
  readonly agent: AgentChoice;
  readonly settings: ModelSettings;
  readonly attachments: readonly string[];
  readonly disabled: boolean;
  readonly session: EditorSession;
  readonly writer: { flush: () => Promise<string | null | undefined> };
  readonly shownCanvas?: () => PlanningCanvas;
  readonly story: Messages["story"];
  /** Waits for queued canvas writes; true when none of them was refused. */
  readonly settledOps: () => Promise<boolean>;
  readonly onRun: OnRun;
  /** Whether the canvas has its own window now, which a production leaves open beside the editor. */
  readonly isDetached?: () => boolean;
}

export interface SubmitOptions {
  /** Runs before the draft is saved; false stops the request and keeps the draft. */
  readonly before?: () => Promise<boolean | void>;
  readonly selection?: StorySelection;
  readonly mayOpenRow?: (() => boolean) | undefined;
  readonly canSend?: () => boolean;
  /** The videos attached when the request was asked for, rather than when it goes out. */
  readonly pointers?: PointerDraft | undefined;
}

const sameIdea = Schema.toEquivalence(Pitch);

const sameOutline = Schema.toEquivalence(Outline);

type Flushed = string | null | undefined;

type SelectionPayload =
  | { readonly kind: "empty" }
  | { readonly kind: "lost" }
  | { readonly kind: "ready"; readonly payload: Payload };

function storyboardFor(
  board: BoardPage,
  plan: Concept,
  target: StoryTarget,
): StoryboardEdit | undefined {
  const seen = target.shotIds ? Option.some(target) : followShots(board.plan.shots, target);
  const matched = Option.flatMap(seen, (selection) => followShots(plan.shots, selection));

  if (Option.isNone(matched) || matched.value.figures?.length !== target.figures?.length)
    return undefined;

  const { selected, shotIds, styleFrames, figures, region, subjects } = matched.value;

  return {
    parent: board.creative.parent ?? board.feedback.id,
    ...(board.creative.base && { base: board.creative.base }),
    plan,
    selected,
    ...(shotIds !== undefined && { shotIds }),
    ...(styleFrames !== undefined && { styleFrames }),
    ...(figures !== undefined && { figures }),
    ...(region !== undefined && { region }),
    ...(subjects !== undefined && { subjects }),
  };
}

function selectionPayload(
  board: BoardPage,
  plan: Concept,
  canvas: PlanningCanvas,
  { target, items }: StorySelection,
): SelectionPayload {
  const ids = filterCanvasIds(canvas.items, items);
  const storyboard = target === undefined ? undefined : storyboardFor(board, plan, target);

  if (ids.length !== items.length || (target !== undefined && storyboard === undefined))
    return { kind: "lost" };

  if (ids.length === 0)
    return storyboard === undefined
      ? { kind: "empty" }
      : { kind: "ready", payload: { storyboard } };

  return {
    kind: "ready",
    payload: { canvas: { selected: ids }, ...(storyboard !== undefined && { storyboard }) },
  };
}

function currentPlan(board: BoardPage, book: Planning) {
  return rowPlan(book, board.key) ?? (board.version === undefined ? board.plan : undefined);
}

function matchesFlush(book: Planning, key: string, flushed: string | null) {
  return book.drafts.find((entry) => entry.base === key)?.token === flushed;
}

function submittedPlan(board: BoardPage, book: Planning, seen: Concept, flushed: Flushed) {
  const plan = currentPlan(board, book);

  if (!plan) return;

  const matches =
    flushed === undefined ? samePlan(plan, seen) : matchesFlush(book, board.key, flushed);

  return matches ? plan : undefined;
}

const shownOf = (board: BoardPage): ShownBoard => ({
  key: board.key,
  plan: board.plan,
  book: board.book,
});

const superseded = (book: Planning, key: string, flushed: Flushed) =>
  flushed !== undefined && matchesFlush(book, key, flushed);

export function planningRequests({
  page,
  item,
  agent,
  settings,
  attachments,
  disabled,
  session,
  writer,
  story,
  settledOps,
  shownCanvas,
  onRun,
  isDetached = () => false,
}: PlanningRequestDeps) {
  const store = itemStore(item.id, item);

  function submit(body: string, payload: Payload, options: SubmitOptions = {}) {
    return send(
      body,
      (book, flushed) => {
        if (!("creative" in payload) || page.kind === "waiting") return Option.some(payload);
        const { creative } = payload;

        if (creative.row) {
          const row = canvasOf(book).items.find((entry) => entry.id === creative.row);

          if (row?.kind !== "row" || row.version !== page.key) return Option.none();
        }

        if (page.kind === "board" && creative.plan) {
          const plan = submittedPlan(page, book, creative.plan, flushed);

          if (
            !plan ||
            creative.adopt?.shots.some((id) => !plan.shots.some((shot) => shot.id === id))
          )
            return Option.none();

          return Option.some({ ...payload, creative: { ...creative, plan } });
        }

        const draft = book.drafts.find((entry) => entry.base === page.key)?.value;
        const source = book.versions.find((entry) => entry.id === page.key)?.value;

        if (page.kind === "outline" && creative.outline) {
          const value = draft ?? source;

          if (
            value?.kind !== "outline" ||
            (flushed === undefined
              ? !sameOutline(value.outline, creative.outline)
              : !matchesFlush(book, page.key, flushed))
          )
            return Option.none();

          return Option.some({ ...payload, creative: { ...creative, outline: value.outline } });
        }

        if (page.kind === "ideas" && creative.ideas) {
          if (source?.kind !== "ideas") return Option.none();
          const selected = draft?.kind === "ideas" ? draft.selected : [];
          const ideas = source.ideas.filter((_, index) => selected.includes(index));

          const seen = creative.ideas;

          if (ideas.length !== seen.length || !ideas.every((idea, i) => sameIdea(idea, seen[i]!)))
            return Option.none();

          return Option.some({ ...payload, creative: { ...creative, ideas } });
        }

        return Option.some(payload);
      },
      options,
    );
  }

  /** `request` builds the payload once queued writes and the draft are saved; none sends nothing. */
  async function send(
    body: string,
    request: (book: Planning, flushed: Flushed) => Option.Option<Payload>,
    options: SubmitOptions = {},
  ) {
    if (disabled || session.get("sending")) return false;
    const ticket = store.ticket();
    const { before, selection, pointers: snapshot } = options;
    const { unchanged } = session.navigation.capture();
    const key = selection && selectionDraftKey(selection.target, selection.items);
    const draft = key && session.get("storyPromptDrafts").get(page.key)?.get(key);
    const owner = { id: item.id, created: item.doc.created };
    const retained = new Set(attachments);
    const attached = snapshot ?? session.get("pointers");
    const unpin = pinFrames(requestPointers(attached));
    let stop: (() => void) | undefined;
    const blankSeen = page.kind === "blank" ? (shownCanvas?.() ?? canvasOf(page.book)) : undefined;
    const blankIds = options.selection?.items.length ? options.selection.items : undefined;
    let blankRefused = false;

    try {
      if (attachments.length)
        stop = session.watchAttachments((paths) => {
          for (const path of retained) if (!paths.includes(path)) retained.delete(path);
        });

      const back = page.kind === "blank" ? BLANK_CANVAS_PICK : pageSelection(page);

      session.set("sending", true);
      const started = startPlanningSend();

      if (!(await settledOps()) || (before && (await before()) === false)) return false;
      const flushed = await writer.flush();
      await store.settled();
      const current = store.data;

      if (!store.current(ticket) || !current || current.doc.created !== item.doc.created)
        return false;
      notePlanningFlushed(started);
      const built = request(bookOf(current), flushed);

      if (Option.isNone(built)) {
        selectionChanged();

        return false;
      }

      const payload = built.value;

      const canSend = () => {
        if (options.canSend && !options.canSend()) return false;

        if (blankSeen === undefined) return true;

        const latest = store.data;

        const ok =
          latest !== undefined &&
          sameBlankSelection(blankSeen, page.book, bookOf(latest), blankIds);

        if (!ok && !blankRefused) {
          blankRefused = true;
          selectionChanged();
        }

        return ok;
      };

      const retry =
        page.kind === "waiting" &&
        body === page.feedback.body &&
        "creative" in payload &&
        payload.creative === page.creative;

      const taken = retry ? [] : attached;
      const pointers = retry ? (page.feedback.pointers ?? []) : requestPointers(taken);

      const chatWithCanvas =
        "creative" in payload &&
        payload.creative.kind !== "produce" &&
        payload.canvas !== undefined;

      const produce = "creative" in payload && payload.creative.kind === "produce";
      const submitted = "creative" in payload ? payload.creative.base : undefined;

      const resultPick = (next: ItemDetail, id: string): StoryPick | null | undefined => {
        if (produce && isDetached()) {
          const made = checkpointed(next, id, submitted);

          return made && versionPick(made);
        }

        if ("creative" in payload || "storyboard" in payload)
          return produce ? null : chatWithCanvas ? { id, index: 0, back } : { id, index: 0 };

        return pinned(session) ? { id, index: 0, back, pinned: true } : undefined;
      };

      let feedbackId: string | undefined;
      let requestKey: string | undefined;

      const sent = await sendRequest(
        current,
        {
          body,
          agent,
          ...settings,
          delivery: "queue",
          ...payload,
          attachments,
          ...(pointers.length > 0 && { pointers }),
        },
        (next, id) => {
          const accepted = next.doc.feedback.find((entry) => entry.id === id);
          feedbackId = id;
          requestKey = accepted?.requestKey;

          session.acceptPrompt(page.key, key, draft?.trim() === body ? draft : undefined, {
            ...owner,
            attachments: [...retained],
            pointerTokens: pointerTokens(taken),
          });

          if (!accepted) return;

          return landResult(item, () => {
            if (!unchanged() || options.mayOpenRow?.() === false) return;
            const pick = resultPick(next, id);

            return {
              needs: pick ?? { id },
              go: () => {
                if (pick !== undefined) session.follow(pick);
                session.set("tab", "chat");
              },
            };
          });
        },
        onRun,
        undefined,
        canSend,
      );

      if (sent === "item")
        notePlanningAccepted(started, {
          ...(feedbackId !== undefined && { feedbackId }),
          ...(requestKey !== undefined && { requestKey }),
        });

      return sent === "item";
    } finally {
      unpin();
      stop?.();

      const currentOwner = store.data ? store.data.doc.created : session.snapshot()?.created;

      if (store.current(ticket) || currentOwner === item.doc.created) session.set("sending", false);
    }
  }

  function ask(body: string, selection: StorySelection): Promise<boolean> {
    const board = page.kind === "board" ? page : undefined;
    const { target, items } = selection;

    if (page.kind === "blank" && target === undefined && items.length > 0) {
      const seen = shownCanvas?.() ?? canvasOf(page.book);

      return send(
        body.trim(),
        (book) =>
          sameBlankSelection(seen, page.book, book, items)
            ? Option.some({ canvas: { selected: items } })
            : Option.none(),
        { selection },
      );
    }

    if (!board || (target === undefined && items.length === 0)) return Promise.resolve(false);

    const seen = shownCanvas?.() ?? canvasOf(board.book);

    const request = (book: Planning, flushed: Flushed) => {
      const plan = currentPlan(board, book);
      const canvas = canvasOf(book);
      const mine = superseded(book, board.key, flushed);

      if ((!plan && target) || !sameShownBoard(shownOf(board), items, seen, book, mine))
        return Option.none();
      const built = selectionPayload(board, plan ?? board.plan, canvas, selection);

      if (built.kind !== "ready") return Option.none();

      if (target && "storyboard" in built.payload) {
        const { storyboard } = built.payload;

        if (
          flushed === undefined
            ? !sameSelectedShots(board.plan, target.selected, storyboard.plan, storyboard.selected)
            : !matchesFlush(book, board.key, flushed)
        )
          return Option.none();
      }

      return Option.some(built.payload);
    };

    return send(target !== undefined ? body.trim() || story.colorBody : body.trim(), request, {
      selection,
    });
  }

  function revise(body: string, target: StoryTarget | undefined, items: readonly string[] = []) {
    return ask(body, { target, items });
  }

  function chat(body: string) {
    if (page.kind === "blank") {
      const seen = shownCanvas?.() ?? canvasOf(page.book);

      const creative = body.trim().startsWith("/")
        ? undefined
        : chatAction({ kind: initialStage(body) }, body);

      const payload: Payload = creative ? { creative } : { canvas: { selected: [] } };

      if (!seen.items.length) return submit(body, payload);

      return send(body, (book) =>
        sameBlankSelection(seen, page.book, book)
          ? Option.some({ ...payload, canvas: { selected: [] } })
          : Option.none(),
      );
    }

    if (page.kind !== "board") return submit(body, { creative: chatAction(page.creative, body) });
    const board = page;
    const seen = shownCanvas?.() ?? canvasOf(board.book);

    const request = (book: Planning, flushed: Flushed) => {
      const plan = submittedPlan(board, book, board.plan, flushed);

      if (!plan) return Option.none();
      const creative = chatAction({ ...board.creative, plan }, body);

      if (creative.kind === "produce") return Option.some<Payload>({ creative });

      const whole = [...seen.items, ...canvasOf(book).items].map((entry) => entry.id);
      const mine = superseded(book, board.key, flushed);

      if (!sameShownBoard(shownOf(board), whole, seen, book, mine)) return Option.none();

      return Option.some<Payload>({ creative, canvas: { selected: [] } });
    };

    return send(body, request);
  }

  return { submit, ask, revise, chat };
}
