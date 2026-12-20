import { Option } from "effect";

import type { PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import type { AgentChoice, ItemDetail, ModelSettings } from "../../api.ts";
import type { Messages } from "../../i18n/index.ts";
import { chatAction, newestPlanning } from "../../lib/creative.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import {
  notePlanningAccepted,
  notePlanningFlushed,
  startPlanningSend,
} from "../../lib/planning-timing.ts";
import type { OnRun } from "../../lib/run.ts";
import type { StorySelection } from "../../lib/story-machine.ts";
import { followShots, type StoryTarget, type StoryboardEdit } from "../../lib/storyboard.ts";
import { filterCanvasIds, type Payload } from "./canvas-data.ts";
import { sendRequest } from "./composer.tsx";
import type { BoardPage, CreativePage } from "./creative-page.ts";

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
  readonly lost: string;
  readonly waitForOps: () => Promise<void>;
  readonly canvas: PlanningCanvas;
  readonly onItem: (item: ItemDetail) => void;
  readonly onRun: OnRun;
}

function storyboardFor(board: BoardPage, target: StoryTarget): StoryboardEdit | undefined {
  const matched = followShots(board.plan.shots, target);

  if (Option.isNone(matched)) return undefined;

  const { selected, shotIds, styleFrames, region, subjects } = matched.value;

  return {
    parent: board.creative.parent ?? board.feedback.id,
    ...(board.creative.base && { base: board.creative.base }),
    plan: board.plan,
    selected,
    ...(shotIds !== undefined && { shotIds }),
    ...(styleFrames !== undefined && { styleFrames }),
    ...(region !== undefined && { region }),
    ...(subjects !== undefined && { subjects }),
  };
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
  lost,
  waitForOps,
  canvas,
  onItem,
  onRun,
}: PlanningRequestDeps) {
  async function submit(body: string, payload: Payload, before?: () => Promise<void>) {
    if (disabled || session.get("sending")) return false;
    const current = session.get("storyPick");

    const chatWithCanvas =
      "creative" in payload && payload.creative.kind !== "produce" && payload.canvas !== undefined;

    const back = page.version
      ? { id: page.version.feedbackId, index: page.version.index, version: page.version.id }
      : { id: page.feedback.id, index: 0 };

    session.set("sending", true);
    const started = startPlanningSend();

    try {
      await before?.();
      await writer.flush();
      notePlanningFlushed(started);

      let feedbackId: string | undefined;
      let requestKey: string | undefined;

      const sent = await sendRequest(
        item,
        { body, agent, ...settings, delivery: "queue", ...payload, attachments },
        (next, id) => {
          feedbackId = id;
          requestKey = next.doc.feedback.find((entry) => entry.id === id)?.requestKey;

          if ("storyboard" in payload) session.rememberRequest(page.key);
          onItem(
            next.planning
              ? { ...next, planning: newestPlanning(session.item?.planning, next.planning) }
              : next,
          );

          if (attachments.length)
            session.set("attachments", (existing) =>
              existing.filter((path) => !attachments.includes(path)),
            );

          if (session.get("storyPick") !== current) return;

          if ("creative" in payload || "storyboard" in payload)
            session.set(
              "storyPick",
              "creative" in payload && payload.creative.kind === "produce"
                ? null
                : chatWithCanvas
                  ? { id, index: 0, back }
                  : { id, index: 0 },
            );

          session.set("tab", "chat");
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
      session.set("sending", false);
    }
  }

  function ask(body: string, selection: StorySelection): Promise<boolean> {
    const board = page.kind === "board" ? page : undefined;

    if (!board) return Promise.resolve(false);
    const { target } = selection;
    const ids = filterCanvasIds(canvas.items, selection.items);

    if (ids.length === 0) {
      if (target === undefined) return Promise.resolve(false);
      const storyboard = storyboardFor(board, target);

      if (storyboard === undefined) return Promise.reject(new Error(lost));

      return submit(body.trim() || story.colorBody, { storyboard });
    }

    let storyboard: StoryboardEdit | undefined;

    if (target !== undefined) {
      storyboard = storyboardFor(board, target);

      if (storyboard === undefined) return Promise.reject(new Error(lost));
    }

    const payload: Payload = {
      canvas: { selected: [...ids] },
      ...(storyboard !== undefined && { storyboard }),
    };

    return submit(
      target !== undefined ? body.trim() || story.colorBody : body.trim(),
      payload,
      waitForOps,
    );
  }

  function revise(body: string, target: StoryTarget | undefined, items: readonly string[] = []) {
    return ask(body, { target, items });
  }

  function chat(body: string) {
    const creative = chatAction(page.creative, body);

    if (page.kind === "board" && creative.kind !== "produce")
      return submit(body, { creative, canvas: { selected: [] } }, waitForOps);

    return submit(body, { creative });
  }

  return { submit, ask, revise, chat };
}
