import { Option } from "effect";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { Adoption } from "../../../../src/core/adoptionSchema.ts";
import type { DraftValue, Planning } from "../../../../src/core/planning.ts";
import {
  rowsOf,
  type CanvasOp,
  type CanvasRow,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import type { Concept } from "../../../../src/core/storyboard.ts";
import { api, type AgentChoice, type ItemDetail, type ModelSettings } from "../../api.ts";
import { StaleRevisionError } from "../../api/client.ts";
import { FreeLimitReached } from "../../api/errors.ts";
import { useMessages } from "../../i18n/index.ts";
import { adoptBody } from "../../lib/adopt.ts";
import { actionFor, type CreativeRequest } from "../../lib/creative.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { itemStore, StaleWrite } from "../../lib/item-store.ts";
import { sendFailed } from "../../lib/notify.ts";
import { planningBook, writePlanning } from "../../lib/planning-lane.ts";
import { draftWriter } from "../../lib/planning-save.ts";
import { noteCanvasEdit } from "../../lib/planning-timing.ts";
import { requestPointers, type PointerDraft } from "../../lib/pointer-draft.ts";
import { pinFrames } from "../../lib/pointer-frames.ts";
import type { OnRun } from "../../lib/run.ts";
import { noAdoptRow, noRowChanges } from "./adopt-flow.tsx";
import { attachedReferences } from "./attachments.tsx";
import { temporaryRowPlace, type RowPlace } from "./canvas-board.ts";
import { rowPlaceIn, rowPlan } from "./canvas-data.ts";
import { useCanvasDetach } from "./canvas-window.tsx";
import type { CreativePage } from "./creative-page.ts";
import {
  FORK_REJECTION,
  forkRowPrepared,
  forkRowRetryKey,
  matchedForkRow,
  type PreparedFork,
} from "./fork-recovery.ts";
import { versionPick } from "./pick-identity.ts";
import { planningRequests } from "./planning-request.ts";
import { planningVersions } from "./planning-versions.ts";
import { useRecentRow } from "./recent-row.ts";
import { usePlanningCanvas } from "./use-planning-canvas.ts";
import { useVideoLock, videoLock } from "./video-lock.ts";

/** A production's row and cuts, and the videos attached and the place the user asked from. */
interface Making {
  readonly row?: string | undefined;
  readonly adoption?: Adoption;
  readonly pointers?: PointerDraft;
  readonly mayOpenRow?: () => boolean;
  /** The page the user asked about, for a request that places or saves a row before it goes out. */
  readonly shown?: CreativePage;
}

export interface PlanningProps {
  page: CreativePage;
  item: ItemDetail;
  onRun: OnRun;
  agent: AgentChoice;
  settings: ModelSettings;
  busy: boolean;
}

export type { PreparedFork } from "./fork-recovery.ts";

export function usePlanningController({ page, item, onRun, agent, settings, busy }: PlanningProps) {
  const { creative: c, story, adopt: adoptText } = useMessages();
  const session = useEditorSession();
  const [sending] = useSessionField("sending");
  const [paths] = useSessionField("attachments");
  const [uploading] = useSessionField("uploading");
  const attachments = attachedReferences(item, paths).map((ref) => ref.path);
  const detach = useCanvasDetach();
  const store = itemStore(item.id, item);
  const writer = draftWriter(session, item, page.key);
  const save = useSyncExternalStore(writer.subscribe, writer.read);
  const { show, select } = planningVersions({ page, item, session, writer });
  const disabled = busy || sending || page.pending || uploading > 0;
  const lock = useVideoLock();
  const busyRef = useRef(busy || page.pending);
  const pageRef = useRef(page);
  const rejectedTypes = [StaleWrite, StaleRevisionError, FreeLimitReached];

  function canSubmitApply() {
    if (session.get("uploading") > 0 || videoLock(session)) return false;

    // A docked request can queue behind an agent that started during the save.
    return (
      !detach?.isDetached() ||
      (!busyRef.current && !store.data?.running && session.getRun().status !== "running")
    );
  }

  function latestPlan(): Option.Option<Concept> {
    const current = pageRef.current;

    if (current.kind !== "board") return Option.none();
    const local = session.get("storyDrafts").get(current.key);

    const saved = rowPlan(planningBook(item), current.key);

    return Option.fromUndefinedOr(local ?? saved ?? (current.version ? undefined : current.plan));
  }

  const board = usePlanningCanvas({
    item,
    page,
    session,
    disabled,
    book: () => planningBook(item),
    plan: latestPlan,
    change,
  });

  const { canvas, commitCanvas, waitForOps } = board;

  function sendOps(
    ops: readonly CanvasOp[],
    before?: PlanningCanvas,
    options?: { readonly record?: boolean },
  ) {
    return commitCanvas(ops, { ...(before !== undefined && { before }), ...options });
  }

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
    settledOps: board.settledOps,
    shownCanvas: board.shownCanvas,
    onRun,
    ...(detach && { isDetached: detach.isDetached }),
  });

  async function reloadFromServer() {
    const ticket = store.ticket();

    try {
      await store.refresh();

      return store.current(ticket) ? store.data : undefined;
    } catch {
      return undefined;
    }
  }

  async function settledBook() {
    await waitForOps();
    await writer.flush();
    await store.settled();

    return planningBook(item);
  }

  async function forkPlanned(
    retryKey: (book: Planning) => string | undefined,
    initialId: string,
    prepare: (book: Planning, rowId: string) => Option.Option<PreparedFork>,
  ): Promise<RowPlace | undefined> {
    if (forkingRef.current || session.get("sending")) return undefined;
    let key: string | undefined;
    let effectiveId = initialId;
    forkingRef.current = true;
    setForking(true);
    let prepared: Option.Option<PreparedFork> = Option.none();

    try {
      const book = await settledBook();
      key = retryKey(book);

      if (key === undefined) return undefined;
      const retryId = retryForks.current.get(key);
      effectiveId = retryId ?? initialId;

      if (retryId === undefined) retryForks.current.set(key, effectiveId);
      const first = prepare(book, effectiveId);

      if (Option.isNone(first)) {
        retryForks.current.delete(key);

        return undefined;
      }

      if (retryId !== undefined && rowPlaceIn(book, retryId) !== undefined) {
        const existing = Option.getOrUndefined(
          matchedForkRow(book, retryId, first.value.base, first.value.plan),
        );

        retryForks.current.delete(key);

        if (existing === undefined) return undefined;
        markRecent(effectiveId);

        return existing;
      }

      prepared = first;

      const copy = await writePlanning(item, (fresh, ifMatch, signal) => {
        const next = prepare(fresh, effectiveId);

        if (Option.isNone(next)) throw FORK_REJECTION.invalid;
        prepared = next;
        const { base, plan, place } = next.value;

        return api.changePlanning(
          item.id,
          { kind: "fork", base, value: { kind: "board", plan }, row: place },
          signal,
          ifMatch,
        );
      });

      if (!copy || Option.isNone(prepared)) return undefined;
      const { base, plan } = prepared.value;
      const placed = Option.getOrUndefined(matchedForkRow(copy, effectiveId, base, plan));

      retryForks.current.delete(key);

      if (placed === undefined) return undefined;
      markRecent(effectiveId);

      return placed;
    } catch (error) {
      if (error === FORK_REJECTION.invalid || error === FORK_REJECTION.changed) {
        if (key !== undefined) retryForks.current.delete(key);

        if (error === FORK_REJECTION.changed) sendFailed(new StaleWrite({ part: "planning" }));

        return undefined;
      }

      sendFailed(error);
      const latest = await reloadFromServer();
      const expected = Option.getOrUndefined(prepared);
      const rejected = rejectedTypes.some((type) => error instanceof type);

      const placed =
        latest?.planning && expected !== undefined
          ? Option.getOrUndefined(
              matchedForkRow(latest.planning, effectiveId, expected.base, expected.plan),
            )
          : undefined;

      if (key !== undefined && (placed !== undefined || rejected)) retryForks.current.delete(key);

      if (placed === undefined) return undefined;
      markRecent(effectiveId);

      return placed;
    } finally {
      forkingRef.current = false;
      setForking(false);
    }
  }

  const forkRow = (row: CanvasRow, place: RowPlace) =>
    forkPlanned(forkRowRetryKey(row), place.id, forkRowPrepared(row, place));

  const forkPrepared = (
    retryKey: string,
    prepare: (book: Planning, rowId: string) => Option.Option<PreparedFork>,
  ) => forkPlanned(() => retryKey, crypto.randomUUID(), prepare);

  useLayoutEffect(() => {
    pageRef.current = page;
    busyRef.current = busy || page.pending;
  }, [page, busy]);

  useEffect(() => {
    writer.resume(session);

    const saveNow = () => {
      void writer.flush().catch(() => {});
    };

    window.addEventListener("pagehide", saveNow);

    return () => {
      window.removeEventListener("pagehide", saveNow);
      saveNow();
    };
  }, [writer, session]);

  function change(value: DraftValue) {
    if (!page.feedback) return;

    if (value.kind === "board") noteCanvasEdit();

    writer.queue(value, page.saved?.token ?? null);

    if (value.kind === "ideas" && page.kind === "ideas")
      session.follow({
        id: page.feedback.id,
        index: 0,
        version: page.key,
        selected: value.selected,
      });
    else if (page.version && !session.get("storyPick")?.version)
      session.follow(versionPick(page.version));
  }

  function act(kind: CreativeRequest["kind"], body: string, made: Making = {}) {
    const { row, adoption, pointers, mayOpenRow, shown } = made;
    const current = shown ?? pageRef.current;

    const avoid =
      kind === "ideas"
        ? current.book.versions.flatMap((v) =>
            v.value.kind === "ideas" ? v.value.ideas.map((i) => i.title) : [],
          )
        : [];

    const base = actionFor(current.creative, kind, avoid);

    const planned =
      kind === "produce" && current.kind === "board" ? { ...base, plan: current.plan } : base;

    const withRow = kind === "produce" && row !== undefined ? { ...planned, row } : planned;

    const creative =
      kind === "produce" && adoption !== undefined ? { ...withRow, adopt: adoption } : withRow;

    return submit(
      body,
      { creative },
      { mayOpenRow, pointers, ...(adoption && { canSend: canSubmitApply }) },
    );
  }

  const retry = () =>
    page.feedback
      ? submit(page.feedback.body, { creative: page.creative })
      : Promise.resolve(false);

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
    } else if (row !== undefined && rowPlaceIn(planningBook(item), row) === undefined) {
      const book = await settledBook();

      if (rowPlaceIn(book, row) === undefined) return false;
    }

    return row === undefined ? {} : { row };
  }

  const make = async (instruction?: string) => {
    if (makingRef.current || session.get("sending")) return false;
    const pointers = session.get("pointers");
    const unpin = pinFrames(requestPointers(pointers));
    const { mayOpenRow } = session.navigation.capture(detach?.isDetached);
    const shown = pageRef.current;
    makingRef.current = true;
    setMaking(true);

    try {
      const placed = await placeActiveRow();

      if (placed === false) return false;

      return await act(
        "produce",
        instruction?.trim() ? c.makeBody + "\n" + instruction.trim() : c.makeBody,
        { ...placed, pointers, mayOpenRow, shown },
      );
    } finally {
      unpin();
      makingRef.current = false;
      setMaking(false);
    }
  };

  const adopt = async (shots: readonly string[], revision: string) => {
    if (makingRef.current || session.get("sending") || busyRef.current || !canSubmitApply())
      return false;
    const pointers = session.get("pointers");
    const unpin = pinFrames(requestPointers(pointers));
    const { mayOpenRow } = session.navigation.capture(detach?.isDetached);
    const shown = pageRef.current;
    makingRef.current = true;
    setMaking(true);

    try {
      const unique = [...new Set(shots)];
      const [first, ...rest] = unique;

      if (first === undefined) return false;
      const placed = await placeActiveRow();

      if (placed === false || !canSubmitApply()) return false;
      const planShots = shown.kind === "board" ? shown.plan.shots : [];
      const adoption: Adoption = { shots: [first, ...rest], revision };

      return await act("produce", adoptBody(planShots, shots, adoptText), {
        ...placed,
        adoption,
        pointers,
        mayOpenRow,
        shown,
      });
    } finally {
      unpin();
      makingRef.current = false;
      setMaking(false);
    }
  };

  const close = () => session.set("storyPick", null);

  return {
    rowChanges: noRowChanges,
    adoptRow: noAdoptRow,
    page,
    agent,
    disabled,
    applyDisabled: disabled || making || lock !== undefined,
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
    forkPrepared,
    forking,
    recentRowId,
    focusNote,
    requestNoteFocus,
    noteFocused,
    reload: () => reloadFromServer(),
    activeRowId,
  };
}
