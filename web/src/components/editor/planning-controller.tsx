import { Option } from "effect";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { Adoption } from "../../../../src/core/adoptionSchema.ts";
import type { DraftValue, Planning } from "../../../../src/core/planning.ts";
import { canvasOf, rowsOf, type CanvasRow } from "../../../../src/core/planningCanvas.ts";
import { api, type AgentChoice, type ItemDetail, type ModelSettings } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { adoptBody } from "../../lib/adopt.ts";
import { actionFor, newestPlanning, type CreativeRequest } from "../../lib/creative.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { itemStore, type Ticket } from "../../lib/item-store.ts";
import { changePlanning } from "../../lib/legacy-planning.ts";
import { sendFailed } from "../../lib/notify.ts";
import { draftWriter } from "../../lib/planning-save.ts";
import { noteCanvasEdit, notePlanningBook } from "../../lib/planning-timing.ts";
import { requestPointers, type PointerDraft } from "../../lib/pointer-draft.ts";
import { pinFrames } from "../../lib/pointer-frames.ts";
import type { OnRun } from "../../lib/run.ts";
import type { Concept } from "../../lib/storyboard.ts";
import { noAdoptRow, noRowChanges } from "./adopt-flow.tsx";
import { attachedReferences } from "./attachments.tsx";
import { temporaryRowPlace, type RowPlace } from "./canvas-board.ts";
import { rowPlaceIn, rowPlan } from "./canvas-data.ts";
import { useCanvasDetach } from "./canvas-window.tsx";
import type { CreativePage } from "./creative-page.ts";
import { navigation, type Navigation } from "./pick-identity.ts";
import { planningRequests } from "./planning-request.ts";
import { planningVersions } from "./planning-versions.ts";
import { useRecentRow } from "./recent-row.ts";
import { usePlanningCanvas } from "./use-planning-canvas.ts";

/** A production's row and cuts, and the videos attached and the place the user asked from. */
interface Making {
  readonly row?: string | undefined;
  readonly adoption?: Adoption;
  readonly pointers?: PointerDraft;
  readonly asked?: Navigation | undefined;
}

export interface PlanningProps {
  page: CreativePage;
  item: ItemDetail;
  onItem: (item: ItemDetail, ticket?: Ticket) => void;
  onRun: OnRun;
  agent: AgentChoice;
  settings: ModelSettings;
  busy: boolean;
}

export function usePlanningController({
  page,
  item,
  onItem: publish,
  onRun,
  agent,
  settings,
  busy,
}: PlanningProps) {
  const { creative: c, story, adopt: adoptText } = useMessages();
  const session = useEditorSession();
  const [, pick] = useSessionField("storyPick");
  const [sending] = useSessionField("sending");
  const [paths] = useSessionField("attachments");
  const [uploading] = useSessionField("uploading");
  const attachments = attachedReferences(item, paths).map((ref) => ref.path);
  const detach = useCanvasDetach();
  const [writer] = useState(() => draftWriter(session, item, page.key, onItem));
  const save = useSyncExternalStore(writer.subscribe, writer.read);
  const { show, select } = planningVersions({ page, item, session, writer });
  const disabled = busy || sending || page.pending || uploading > 0;
  const [initial] = useState(page.saved);
  const latestBookRef = useRef(page.book);

  function onItem(next: ItemDetail, ticket?: Ticket) {
    if (next.planning) notePlanningBook(next.id, next.planning);
    publish(next, ticket);
  }

  function updateBook(next: Planning) {
    const merged = newestPlanning(latestBookRef.current, next);

    latestBookRef.current = merged;
    writer.update(merged);

    return merged;
  }

  const pageRef = useRef(page);

  const latestPlanRef = useRef<{ key: string; plan: Concept | undefined }>({
    key: page.key,
    plan: page.kind === "board" ? page.plan : undefined,
  });

  function latestPlan(): Option.Option<Concept> {
    const current = pageRef.current;

    if (current.kind !== "board") return Option.none();
    const local = session.get("storyDrafts").get(current.key);

    const changed =
      latestPlanRef.current.key === current.key ? latestPlanRef.current.plan : undefined;

    return Option.some(local ?? changed ?? current.plan);
  }

  const board = usePlanningCanvas({
    item,
    page,
    session,
    disabled,
    saved: updateBook,
    reload: async (signal) => {
      if ((await reloadFromServer(signal)) === undefined)
        throw new Error("The canvas didn't reload.");
    },
    book: () => latestBookRef.current,
    plan: latestPlan,
    change,
  });

  const { canvas, commitCanvas, sendOps, waitForOps } = board;

  const [forking, setForking] = useState(false);
  const forkingRef = useRef(false);
  const [making, setMaking] = useState(false);
  const makingRef = useRef(false);
  const retryForks = useRef(new Map<string, string>());
  const { recentRowId, markRecent } = useRecentRow();
  const [focusNote, setFocusNote] = useState<string | undefined>(undefined);

  function requestNoteFocus(id: string) {
    setFocusNote(id);
  }

  function noteFocused(id: string): boolean {
    if (focusNote !== id) return false;
    setFocusNote(undefined);

    return true;
  }

  const activeRow = rowsOf(canvas).find((row) => row.version === page.key);
  const activeRowId = activeRow?.id;

  const { submit, ask, revise, chat } = planningRequests({
    page,
    item,
    agent,
    settings,
    attachments,
    disabled,
    session,
    writer,
    story,
    lost: c.lost,
    settledOps: board.settledOps,
    acknowledgedCanvas: () => canvasOf(latestBookRef.current),
    latestPlan,
    onItem,
    onRun,
    ...(detach && { isDetached: detach.isDetached }),
  });

  async function reloadFromServer(signal?: AbortSignal) {
    try {
      const ticket = itemStore(item.id, item).ticket();
      const latest = await api.item(item.id, signal);

      signal?.throwIfAborted();

      const book =
        latest.planning === undefined
          ? undefined
          : newestPlanning(
              latestBookRef.current,
              newestPlanning(session.item?.planning, latest.planning),
            );

      const merged = book === undefined ? latest : { ...latest, planning: book };

      if (book !== undefined) latestBookRef.current = book;
      onItem(merged, ticket);

      return merged;
    } catch {
      return undefined;
    }
  }

  async function settledBook() {
    await waitForOps();
    await writer.flush();

    return latestBookRef.current;
  }

  async function forkRow(row: CanvasRow, place: RowPlace): Promise<RowPlace | undefined> {
    if (forkingRef.current || session.get("sending")) return undefined;
    forkingRef.current = true;
    setForking(true);
    const retryId = retryForks.current.get(row.id);
    let effective: RowPlace = retryId === undefined ? place : { ...place, id: retryId };

    if (retryId === undefined) retryForks.current.set(row.id, place.id);

    try {
      await waitForOps();
      await writer.flush();

      if (retryId !== undefined && rowPlaceIn(latestBookRef.current, retryId) !== undefined) {
        retryForks.current.set(row.id, place.id);
        effective = place;
      }

      const currentPage = pageRef.current;

      const sourcePlan =
        currentPage.kind === "board" &&
        row.version === currentPage.key &&
        latestPlanRef.current.key === currentPage.key
          ? (latestPlanRef.current.plan ?? currentPage.plan)
          : rowPlan(latestBookRef.current, row.version);

      if (sourcePlan === undefined) {
        retryForks.current.delete(row.id);

        return undefined;
      }

      const copy = await changePlanning(item, {
        kind: "fork",
        base: row.version,
        value: { kind: "board", plan: sourcePlan },
        row: effective,
      });

      const merged = updateBook(copy);
      retryForks.current.delete(row.id);
      markRecent(effective.id);

      return rowPlaceIn(merged, effective.id) ?? effective;
    } catch (error) {
      sendFailed(error);
      const latest = await reloadFromServer();

      const placed =
        latest?.planning === undefined ? undefined : rowPlaceIn(latest.planning, effective.id);

      if (placed !== undefined) {
        retryForks.current.delete(row.id);
        markRecent(effective.id);

        return placed;
      }

      if (latest !== undefined) retryForks.current.delete(row.id);

      return undefined;
    } finally {
      forkingRef.current = false;
      setForking(false);
    }
  }

  useLayoutEffect(() => {
    pageRef.current = page;

    if (page.kind === "board") latestPlanRef.current = { key: page.key, plan: page.plan };
  }, [page]);

  useEffect(() => {
    latestBookRef.current = page.book;
  }, [page.book]);

  useEffect(() => {
    writer.resume(initial);

    const saveNow = () => {
      void writer.flush().catch(() => {});
    };

    window.addEventListener("pagehide", saveNow);

    return () => {
      window.removeEventListener("pagehide", saveNow);
      saveNow();
    };
  }, [writer, initial]);

  function change(value: DraftValue) {
    if (value.kind === "board") noteCanvasEdit();

    if (value.kind === "board" && page.kind === "board")
      latestPlanRef.current = { key: page.key, plan: value.plan };

    writer.queue(value);

    if (value.kind === "ideas")
      pick({ id: page.feedback.id, index: 0, version: page.key, selected: value.selected });
    else if (page.version && !session.get("storyPick")?.version) show(page.version);
  }

  function act(kind: CreativeRequest["kind"], body: string, made: Making = {}) {
    const { row, adoption, pointers, asked } = made;
    const current = pageRef.current;

    const avoid =
      kind === "ideas"
        ? current.book.versions.flatMap((v) =>
            v.value.kind === "ideas" ? v.value.ideas.map((i) => i.title) : [],
          )
        : [];

    const base = actionFor(current.creative, kind, avoid);

    const planned =
      kind === "produce" &&
      current.kind === "board" &&
      latestPlanRef.current.key === current.key &&
      latestPlanRef.current.plan !== undefined
        ? { ...base, plan: latestPlanRef.current.plan }
        : base;

    const withRow = kind === "produce" && row !== undefined ? { ...planned, row } : planned;

    const creative =
      kind === "produce" && adoption !== undefined ? { ...withRow, adopt: adoption } : withRow;

    return submit(body, { creative }, { asked, pointers });
  }

  const retry = () => submit(page.feedback.body, { creative: page.creative });

  async function placeActiveRow() {
    let row = activeRowId;

    if (row === undefined && page.kind === "board" && page.version !== undefined) {
      row = crypto.randomUUID();
      const place = temporaryRowPlace(canvas.items);

      const placed: CanvasRow = {
        id: row,
        kind: "row",
        x: place.x,
        y: place.y,
        version: page.version.id,
      };

      if (!(await commitCanvas([{ op: "add", item: placed }], { record: false }))) return false;
    } else if (row !== undefined && rowPlaceIn(latestBookRef.current, row) === undefined) {
      await waitForOps();

      if (rowPlaceIn(latestBookRef.current, row) === undefined) return false;
    }

    return row === undefined ? {} : { row };
  }

  /**
   * With a canvas window, where the user was before the row is placed, so a page picked meanwhile
   * stays. Docked, the request goes by the pick it leaves from.
   */
  const askedFrom = () => (detach?.isDetached() ? navigation(session) : undefined);

  const make = async (instruction?: string) => {
    if (makingRef.current || session.get("sending")) return false;
    const pointers = session.get("pointers");
    const unpin = pinFrames(requestPointers(pointers));
    const asked = askedFrom();
    makingRef.current = true;
    setMaking(true);

    try {
      const placed = await placeActiveRow();

      if (placed === false) return false;

      return await act(
        "produce",
        instruction?.trim() ? c.makeBody + "\n" + instruction.trim() : c.makeBody,
        { ...placed, pointers, asked },
      );
    } finally {
      unpin();
      makingRef.current = false;
      setMaking(false);
    }
  };

  const adopt = async (shots: readonly string[], revision: string) => {
    if (makingRef.current || session.get("sending")) return false;
    const pointers = session.get("pointers");
    const unpin = pinFrames(requestPointers(pointers));
    const asked = askedFrom();
    makingRef.current = true;
    setMaking(true);

    try {
      const unique = [...new Set(shots)];
      const [first, ...rest] = unique;

      if (first === undefined) return false;
      const placed = await placeActiveRow();

      if (placed === false) return false;
      const current = pageRef.current;
      const planShots = current.kind === "board" ? current.plan.shots : [];
      const adoption: Adoption = { shots: [first, ...rest], revision };

      return await act("produce", adoptBody(planShots, shots, adoptText), {
        ...placed,
        adoption,
        pointers,
        asked,
      });
    } finally {
      unpin();
      makingRef.current = false;
      setMaking(false);
    }
  };

  const close = () => pick(null);

  return {
    rowChanges: noRowChanges,
    adoptRow: noAdoptRow,
    page,
    agent,
    disabled,
    change,
    revise,
    ask,
    act,
    make,
    adopt,
    making,
    close,
    retry,
    show,
    select,
    chat,
    attachments,
    save,
    writer,
    item,
    references: item.references,
    canvas,
    sendOps,
    commitCanvas,
    updateShot: board.updateShot,
    holdShot: board.holdShot,
    history: board.history,
    cutEditing: board.cutEditing,
    setCutLock: board.setCutLock,
    waitForOps,
    settledBook,
    forkRow,
    forking,
    recentRowId,
    focusNote,
    requestNoteFocus,
    noteFocused,
    reload: () => reloadFromServer(),
    activeRowId,
  };
}
