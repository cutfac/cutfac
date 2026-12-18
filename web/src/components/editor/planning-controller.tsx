import { Option, Result } from "effect";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import type { DraftValue, PlanVersion } from "../../../../src/core/planning.ts";
import {
  applyCanvasOps,
  canvasOf,
  rowsOf,
  type CanvasRow,
} from "../../../../src/core/planningCanvas.ts";
import { api, type AgentChoice, type ItemDetail, type ModelSettings } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { actionFor, chatAction, newestPlanning, type CreativeRequest } from "../../lib/creative.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { sendFailed } from "../../lib/notify.ts";
import { draftWriter } from "../../lib/planning-save.ts";
import type { OnRun } from "../../lib/run.ts";
import { followShots, type Concept, type StoryTarget } from "../../lib/storyboard.ts";
import { attachedReferences } from "./attachments.tsx";
import { temporaryRowPlace, type RowPlace } from "./canvas-board.ts";
import { rowPlaceIn, rowPlan, type Payload } from "./canvas-data.ts";
import { useCanvasOps } from "./canvas-ops.ts";
import { sendRequest } from "./composer.tsx";
import type { CreativePage } from "./creative-page.ts";
import { PlanningContext } from "./planning-context.ts";

export interface PlanningProps {
  page: CreativePage;
  item: ItemDetail;
  onItem: (item: ItemDetail) => void;
  onRun: OnRun;
  agent: AgentChoice;
  settings: ModelSettings;
  busy: boolean;
}

export function usePlanningController({
  page,
  item,
  onItem,
  onRun,
  agent,
  settings,
  busy,
}: PlanningProps) {
  const { creative: c, story } = useMessages();
  const session = useEditorSession();
  const [, pick] = useSessionField("storyPick");
  const [, setTab] = useSessionField("tab");
  const [sending, setSending] = useSessionField("sending");
  const [paths, setPaths] = useSessionField("attachments");
  const [uploading] = useSessionField("uploading");
  const attachments = attachedReferences(item, paths).map((ref) => ref.path);
  const [writer] = useState(() => draftWriter(session, item, page.key, onItem));
  const save = useSyncExternalStore(writer.subscribe, writer.read);
  const disabled = busy || sending || page.pending || uploading > 0;
  const [initial] = useState(page.saved);
  const latestBookRef = useRef(page.book);

  const { pendingOps, sendOps, waitForOps } = useCanvasOps(
    item.id,
    (next) => {
      const merged = newestPlanning(latestBookRef.current, next);

      latestBookRef.current = merged;
      writer.update(merged);
    },
    async () => {
      await reloadFromServer();
    },
  );

  const pageRef = useRef(page);

  const latestPlanRef = useRef<{ key: string; plan: Concept | undefined }>({
    key: page.key,
    plan: page.kind === "board" ? page.plan : undefined,
  });

  const [forking, setForking] = useState(false);
  const forkingRef = useRef(false);
  const makingRef = useRef(false);
  const retryForks = useRef(new Map<string, string>());
  const [recentRowId, setRecentRowId] = useState<string | undefined>(undefined);
  const recentTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const canvas = useMemo(() => {
    const base = canvasOf(page.book);
    const applied = applyCanvasOps(base, pendingOps, page.book.versions);

    return Result.isSuccess(applied) ? applied.success : base;
  }, [page.book, pendingOps]);

  const activeRow = rowsOf(canvas).find((row) => row.version === page.key);
  const activeRowId = activeRow?.id;

  async function reloadFromServer() {
    try {
      const latest = await api.item(item.id);

      const book =
        latest.planning === undefined
          ? undefined
          : newestPlanning(
              latestBookRef.current,
              newestPlanning(session.item?.planning, latest.planning),
            );

      const merged = book === undefined ? latest : { ...latest, planning: book };

      if (book !== undefined) latestBookRef.current = book;
      onItem(merged);

      return merged;
    } catch {
      return undefined;
    }
  }

  function markRecent(id: string) {
    setRecentRowId(id);
    clearTimeout(recentTimer.current);
    recentTimer.current = setTimeout(() => setRecentRowId(undefined), 1600);
  }

  async function forkRow(row: CanvasRow, place: RowPlace): Promise<RowPlace | undefined> {
    if (forkingRef.current || session.get("sending")) return undefined;
    forkingRef.current = true;
    setForking(true);
    const retryId = retryForks.current.get(row.id);
    const effective: RowPlace = retryId === undefined ? place : { ...place, id: retryId };

    if (retryId === undefined) retryForks.current.set(row.id, place.id);

    try {
      await waitForOps();
      await writer.flush();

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

      const copy = await api.changePlanning(item.id, {
        kind: "fork",
        base: row.version,
        value: { kind: "board", plan: sourcePlan },
        row: effective,
      });

      const merged = newestPlanning(latestBookRef.current, copy);

      latestBookRef.current = merged;
      writer.update(merged);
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

  useEffect(
    () => () => {
      clearTimeout(recentTimer.current);
    },
    [],
  );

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
    if (value.kind === "board" && page.kind === "board")
      latestPlanRef.current = { key: page.key, plan: value.plan };

    writer.queue(value);

    if (value.kind === "ideas")
      pick({ id: page.feedback.id, index: 0, version: page.key, selected: value.selected });
    else if (page.version && !session.get("storyPick")?.version) show(page.version);
  }

  async function submit(body: string, payload: Payload) {
    if (disabled || session.get("sending")) return false;
    const current = session.get("storyPick");
    setSending(true);

    try {
      await writer.flush();

      const sent = await sendRequest(
        item,
        { body, agent, ...settings, delivery: "queue", ...payload, attachments },
        (next, id) => {
          if ("storyboard" in payload) session.rememberRequest(page.key);
          onItem(
            next.planning
              ? { ...next, planning: newestPlanning(session.item?.planning, next.planning) }
              : next,
          );

          if (attachments.length)
            setPaths((existing) => existing.filter((path) => !attachments.includes(path)));

          if (session.get("storyPick") !== current) return;
          pick(
            "creative" in payload && payload.creative.kind === "produce" ? null : { id, index: 0 },
          );
          setTab("chat");
        },
        onRun,
      );

      return sent === "item";
    } finally {
      setSending(false);
    }
  }

  function revise(body: string, target: StoryTarget) {
    if (page.kind !== "board") return Promise.resolve(false);
    const { plan } = page;
    const matched = followShots(plan.shots, target);

    if (Option.isNone(matched)) return Promise.reject(new Error(c.lost));

    return submit(body.trim() || story.colorBody, {
      storyboard: {
        parent: page.creative.parent ?? page.feedback.id,
        ...(page.creative.base && { base: page.creative.base }),
        plan,
        ...matched.value,
      },
    });
  }

  function act(kind: CreativeRequest["kind"], body: string, row?: string) {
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

    const creative = kind === "produce" && row !== undefined ? { ...planned, row } : planned;

    return submit(body, { creative });
  }

  function show(version: PlanVersion) {
    pick({ id: version.feedbackId, index: version.index, version: version.id });
  }

  async function select(kind: "select" | "checkpoint" | "discard" | "fork", target = page.key) {
    if (!page.version || session.get("sending")) return;
    const current = session.get("storyPick");
    setSending(true);

    try {
      if (kind === "fork") {
        if (page.kind !== "board" && page.kind !== "outline") return;

        const value =
          page.kind === "board"
            ? { kind: page.kind, plan: page.plan }
            : { kind: page.kind, outline: page.outline };

        const copy = await api.changePlanning(item.id, { kind, base: page.key, value });
        writer.update(copy);
        writer.clear();

        if (session.get("storyPick") === current) show(copy.versions.at(-1)!);

        return;
      }

      await writer.flush();

      const latest = await api.changePlanning(item.id, {
        kind,
        base: target,
        expected: kind === "select" ? (page.book.current ?? null) : (page.saved?.token ?? null),
      });

      writer.update(latest);
      writer.clear();

      if (session.get("storyPick") !== current) return;
      const next = latest.versions.find((v) => v.id === latest.current);

      if (next && kind !== "discard") show(next);
    } catch (error) {
      sendFailed(error);
    } finally {
      setSending(false);
    }
  }

  const chat = (body: string) => submit(body, { creative: chatAction(page.creative, body) });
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

      if (!(await sendOps([{ op: "add", item: placed }]))) return false;
    } else if (row !== undefined && rowPlaceIn(latestBookRef.current, row) === undefined) {
      await waitForOps();

      if (rowPlaceIn(latestBookRef.current, row) === undefined) return false;
    }

    return { row };
  }

  const make = async (instruction?: string) => {
    if (makingRef.current || session.get("sending")) return false;
    makingRef.current = true;

    try {
      const placed = await placeActiveRow();

      if (placed === false) return false;

      return await act(
        "produce",
        instruction?.trim() ? c.makeBody + "\n" + instruction.trim() : c.makeBody,
        placed.row,
      );
    } finally {
      makingRef.current = false;
    }
  };

  const close = () => pick(null);

  return {
    page,
    agent,
    disabled,
    change,
    revise,
    act,
    make,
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
    forkRow,
    forking,
    recentRowId,
    reload: reloadFromServer,
    activeRowId,
  };
}

export function PlanningProvider({
  options,
  children,
}: {
  options: PlanningProps;
  children: ReactNode;
}) {
  const planning = usePlanningController(options);

  return <PlanningContext value={planning}>{children}</PlanningContext>;
}
