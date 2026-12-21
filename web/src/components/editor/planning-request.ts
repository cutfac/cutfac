import { Option } from "effect";

import type { Planning } from "../../../../src/core/planning.ts";
import { canvasOf, type PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import type { AgentChoice, ItemDetail, ModelSettings } from "../../api.ts";
import type { Messages } from "../../i18n/index.ts";
import { chatAction } from "../../lib/creative.ts";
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
import type { BoardPage, CreativePage } from "./creative-page.ts";
import { editorOn, landResult } from "./open-editor.ts";
import {
  navigation,
  pageSelection,
  pinned,
  stillAt,
  versionPick,
  type Navigation,
} from "./pick-identity.ts";
import { selectionChanged } from "./planning-selection.ts";
import { sendRequest } from "./request-send.ts";

export interface PlanningRequestDeps {
  readonly page: CreativePage;
  readonly item: ItemDetail;
  readonly agent: AgentChoice;
  readonly settings: ModelSettings;
  readonly attachments: readonly string[];
  readonly disabled: boolean;
  readonly session: EditorSession;
  readonly writer: { flush: () => Promise<void> };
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
  /** Where the user was when they asked, if getting the request ready took a while before this. */
  readonly asked?: Navigation | undefined;
  /** The videos attached when the request was asked for, rather than when it goes out. */
  readonly pointers?: PointerDraft | undefined;
}

/** The version a production checkpointed from the submitted draft, which its row now shows. */
function checkpointed(next: ItemDetail, id: string, submitted: string | undefined) {
  const base = next.doc.feedback.find((entry) => entry.id === id)?.creative?.base;

  if (submitted === undefined || base === undefined || base === submitted) return undefined;
  const version = next.planning?.versions.find((entry) => entry.id === base);

  return version?.parent === submitted ? version : undefined;
}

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

/** What a selection asks about, read from the settled canvas and the latest plan. */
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
  onRun,
  isDetached = () => false,
}: PlanningRequestDeps) {
  const store = itemStore(item.id, item);

  function submit(body: string, payload: Payload, options: SubmitOptions = {}) {
    return send(
      body,
      (book) => {
        if (!("creative" in payload) || page.kind === "waiting") return Option.some(payload);
        const { creative } = payload;

        if (
          creative.row &&
          !canvasOf(book).items.some((entry) => entry.kind === "row" && entry.id === creative.row)
        )
          return Option.none();

        if (page.kind === "board" && creative.plan) {
          const plan = currentPlan(page, book);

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

          if (value?.kind !== "outline") return Option.none();

          return Option.some({ ...payload, creative: { ...creative, outline: value.outline } });
        }

        if (page.kind === "ideas" && creative.ideas) {
          if (source?.kind !== "ideas") return Option.none();
          const selected = draft?.kind === "ideas" ? draft.selected : [];
          const ideas = source.ideas.filter((_, index) => selected.includes(index));

          if (ideas.length !== creative.ideas.length) return Option.none();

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
    request: (book: Planning) => Option.Option<Payload>,
    options: SubmitOptions = {},
  ) {
    if (disabled || session.get("sending")) return false;
    const ticket = store.ticket();
    const { before, selection, pointers: snapshot } = options;
    const asked = options.asked ?? navigation(session);
    const key = selection && selectionDraftKey(selection.target, selection.items);
    const draft = key && session.get("storyPromptDrafts").get(page.key)?.get(key);
    const owner = { id: item.id, created: item.doc.created };
    const retained = new Set(attachments);
    const attached = snapshot ?? session.get("pointers");
    const unpin = pinFrames(requestPointers(attached));
    let stop: (() => void) | undefined;

    try {
      if (attachments.length)
        stop = session.watchAttachments((paths) => {
          for (const path of retained) if (!paths.includes(path)) retained.delete(path);
        });

      const back = pageSelection(page);
      const begun = editorOn(session);

      session.set("sending", true);
      const started = startPlanningSend();

      if (!(await settledOps()) || (before && (await before()) === false)) return false;
      await writer.flush();
      await store.settled();
      const current = store.data;

      if (!store.current(ticket) || !current || current.doc.created !== item.doc.created)
        return false;
      notePlanningFlushed(started);
      const built = request(bookOf(current));

      if (Option.isNone(built)) {
        selectionChanged();

        return false;
      }

      const payload = built.value;

      // A retry sends a waiting page's own request again, as it was; it keeps the videos it went with.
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

      /** Where the result takes the canvas, by the canvas as it is once it lands. */
      const resultPick = (next: ItemDetail, id: string): StoryPick | null | undefined => {
        if (produce && isDetached()) {
          const made = checkpointed(next, id, submitted);

          return made && versionPick(made);
        }

        if ("creative" in payload || "storyboard" in payload)
          return produce ? null : chatWithCanvas ? { id, index: 0, back } : { id, index: 0 };

        // An implicit pick follows a canvas request once it has a result; a pin does so and stays one.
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
          feedbackId = id;
          requestKey = next.doc.feedback.find((entry) => entry.id === id)?.requestKey;

          session.acceptPrompt(page.key, key, draft?.trim() === body ? draft : undefined, {
            ...owner,
            attachments: [...retained],
            pointerTokens: pointerTokens(taken),
          });

          landResult(
            session,
            begun,
            () => {},
            () => {
              if (!stillAt(session, asked)) return undefined;
              const pick = resultPick(next, id);

              return {
                needs: pick ?? undefined,
                go: () => {
                  if (!stillAt(session, asked)) return;

                  if (pick !== undefined) session.set("storyPick", pick);
                  session.set("tab", "chat");
                },
              };
            },
          );
        },
        onRun,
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

      if (store.current(ticket)) session.set("sending", false);
    }
  }

  function ask(body: string, selection: StorySelection): Promise<boolean> {
    const board = page.kind === "board" ? page : undefined;
    const { target, items } = selection;

    if (!board || (target === undefined && items.length === 0)) return Promise.resolve(false);

    const request = (book: Planning) => {
      const plan = currentPlan(board, book);

      if (!plan && target) return Option.none();
      const built = selectionPayload(board, plan ?? board.plan, canvasOf(book), selection);

      return built.kind === "ready" ? Option.some(built.payload) : Option.none();
    };

    return send(target !== undefined ? body.trim() || story.colorBody : body.trim(), request, {
      selection,
    });
  }

  function revise(body: string, target: StoryTarget | undefined, items: readonly string[] = []) {
    return ask(body, { target, items });
  }

  /** On the board, the request carries the plan as it is once every queued write has landed. */
  function chat(body: string) {
    if (page.kind !== "board") return submit(body, { creative: chatAction(page.creative, body) });
    const board = page;

    const request = (book: Planning) => {
      const plan = currentPlan(board, book);

      if (!plan) return Option.none();
      const creative = chatAction({ ...board.creative, plan }, body);

      return Option.some<Payload>(
        creative.kind === "produce" ? { creative } : { creative, canvas: { selected: [] } },
      );
    };

    return send(body, request);
  }

  return { submit, ask, revise, chat };
}
