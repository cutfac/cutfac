import { Panel, ViewportPortal, useOptionsStore } from "@xyflow/react";
import { Option } from "effect";
import { Undo2Icon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import type { CanvasChangeRecord } from "../../../../src/core/canvasChange.ts";
import { canvasLayout } from "../../../../src/core/canvasLayout.ts";
import { canvasOf } from "../../../../src/core/planningCanvas.ts";
import { api } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  advanceSnapshot,
  canvasChangeSeenFor,
  latestCanvasChangeEvent,
  pillOutdated,
  pillSnapshot,
  skippedCounts,
  type CanvasChangeCounts,
  type CanvasChangeSeenStore,
  type PillSnapshot,
} from "../../lib/canvas-change.ts";
import { sendFailed } from "../../lib/notify.ts";
import { canvasUserOps, subscribeCanvasUserOps } from "./canvas-ops.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { usePlanning } from "./planning-context.ts";

const HIGHLIGHT_GRACE_MS = 600;

const FADE_MS = 500;

const UNDONE_MS = 4000;

const seenByItem: CanvasChangeSeenStore = new Map();

interface Highlight {
  readonly key: number;
  readonly ids: readonly string[];
  readonly fading: boolean;
}

type Pill =
  | {
      readonly kind: "apply";
      readonly record: CanvasChangeRecord;
      readonly counts: CanvasChangeCounts;
      readonly userOps: number;
      readonly snapshot: PillSnapshot;
    }
  | { readonly kind: "undone"; readonly skipped: number };

interface Transient {
  readonly highlight: Highlight | undefined;
  readonly pill: Pill | undefined;
}

const EMPTY_TRANSIENT: Transient = { highlight: undefined, pill: undefined };

const transients = new Map<string, Transient>();

const transientListeners = new Set<() => void>();

interface ChangeTimers {
  clear?: ReturnType<typeof setTimeout>;
  done?: ReturnType<typeof setTimeout>;
}

const timersByItem = new Map<string, ChangeTimers>();

let nextKey = 0;

function subscribeTransient(listener: () => void) {
  transientListeners.add(listener);

  return () => {
    transientListeners.delete(listener);
  };
}

function setTransient(key: string, change: (current: Transient) => Transient) {
  const current = transients.get(key) ?? EMPTY_TRANSIENT;
  const next = change(current);

  if (next === current) return;
  transients.set(key, next);

  for (const listener of transientListeners) listener();
}

function timersFor(key: string) {
  const existing = timersByItem.get(key);

  if (existing !== undefined) return existing;

  const created: ChangeTimers = {};

  timersByItem.set(key, created);

  return created;
}

export function CanvasAgentChange() {
  const t = useMessages().canvasChange;
  const { page, item, writer } = usePlanning()!;
  const view = useCanvasWindow();
  const container = useOptionsStore((state) => state.domNode);
  const changes = page.book.canvasChanges;
  const itemKey = `${item.id}:${item.doc.created ?? ""}`;

  const transient = useSyncExternalStore(
    subscribeTransient,
    () => transients.get(itemKey) ?? EMPTY_TRANSIENT,
  );

  const userOps = useSyncExternalStore(subscribeCanvasUserOps, () => canvasUserOps(item.id));

  const [undoing, setUndoing] = useState(false);
  const { highlight, pill } = transient;
  const bookRef = useRef(page.book);

  useLayoutEffect(() => {
    bookRef.current = page.book;
  }, [page.book]);

  useEffect(() => {
    const result = canvasChangeSeenFor(seenByItem, itemKey, changes);
    const latest = latestCanvasChangeEvent(result.events);

    if (Option.isNone(latest)) return;
    const event = latest.value;
    const key = nextKey++;
    const timers = timersFor(itemKey);

    if (event.kind === "apply") {
      const total = event.counts.added + event.counts.changed + event.counts.removed;

      if (total === 0) {
        setTransient(itemKey, (current) =>
          current.pill?.kind === "apply" ? { ...current, pill: undefined } : current,
        );

        return;
      }

      clearTimeout(timers.done);
      clearTimeout(timers.clear);
      setTransient(itemKey, () => ({
        highlight: { key, ids: event.ids, fading: false },
        pill: {
          kind: "apply",
          record: event.record,
          counts: event.counts,
          userOps: canvasUserOps(item.id),
          snapshot: pillSnapshot(bookRef.current),
        },
      }));

      return;
    }

    clearTimeout(timers.clear);
    setTransient(itemKey, () => ({
      highlight: { key, ids: event.ids, fading: false },
      pill: { kind: "undone", skipped: event.counts.skipped },
    }));
    clearTimeout(timers.done);
    timers.done = setTimeout(() => {
      setTransient(itemKey, (current) =>
        current.pill?.kind === "undone" ? { ...current, pill: undefined } : current,
      );
    }, UNDONE_MS);
  }, [changes, itemKey, item.id]);

  useEffect(() => {
    if (highlight === undefined || highlight.fading || container === null) return;
    const key = highlight.key;
    let waiting = true;

    const grace = setTimeout(() => {
      waiting = false;
    }, HIGHLIGHT_GRACE_MS);

    const dismiss = () => {
      if (waiting) return;

      if (view.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        setTransient(itemKey, (current) =>
          current.highlight?.key === key ? { ...current, highlight: undefined } : current,
        );

        return;
      }

      setTransient(itemKey, (current) =>
        current.highlight?.key === key
          ? { ...current, highlight: { ...current.highlight, fading: true } }
          : current,
      );
      const timers = timersFor(itemKey);

      clearTimeout(timers.clear);
      timers.clear = setTimeout(() => {
        setTransient(itemKey, (current) =>
          current.highlight?.key === key ? { ...current, highlight: undefined } : current,
        );
      }, FADE_MS);
    };

    container.addEventListener("pointerdown", dismiss, true);
    container.addEventListener("wheel", dismiss, { capture: true, passive: true });
    container.addEventListener("keydown", dismiss, true);

    return () => {
      clearTimeout(grace);
      container.removeEventListener("pointerdown", dismiss, true);
      container.removeEventListener("wheel", dismiss, true);
      container.removeEventListener("keydown", dismiss, true);
    };
  }, [highlight, container, itemKey, view]);

  const canvas = useMemo(() => canvasOf(page.book), [page.book]);

  const record =
    pill?.kind === "apply"
      ? (changes?.findLast((entry) => entry.feedback === pill.record.feedback) ?? pill.record)
      : undefined;

  const snapshot =
    pill?.kind === "apply" && record !== undefined
      ? advanceSnapshot(pill.snapshot, record, page.book)
      : undefined;

  const outdated =
    pill?.kind === "apply" &&
    record !== undefined &&
    snapshot !== undefined &&
    pillOutdated(record, item.doc.feedback, canvas, {
      book: page.book,
      snapshot,
      userEdited: userOps > pill.userOps,
    });

  useEffect(() => {
    if (pill?.kind !== "apply" || snapshot === undefined || snapshot === pill.snapshot) return;

    setTransient(itemKey, (current) =>
      current.pill?.kind === "apply" &&
      current.pill.record.feedback === pill.record.feedback &&
      current.pill.snapshot !== snapshot
        ? { ...current, pill: { ...current.pill, snapshot } }
        : current,
    );
  }, [itemKey, pill, snapshot]);

  useEffect(() => {
    if (pill?.kind !== "apply" || !outdated) return;

    setTransient(itemKey, (current) =>
      current.pill?.kind === "apply" && current.pill.record.feedback === pill.record.feedback
        ? { ...current, pill: undefined }
        : current,
    );
  }, [itemKey, outdated, pill]);

  const layout = useMemo(() => canvasLayout(page.book), [page.book]);

  const boxes = useMemo(() => {
    if (highlight === undefined) return [];
    const ids = new Set(highlight.ids);

    return layout.items.filter((entry) => ids.has(entry.id));
  }, [highlight, layout]);

  async function undo(feedback: string) {
    if (undoing) return;
    setUndoing(true);

    try {
      const result = await api.changePlanning(item.id, { kind: "canvas-undo", feedback });

      writer.update(result);
    } catch (error) {
      sendFailed(error);
    } finally {
      setUndoing(false);
    }
  }

  const total =
    pill?.kind === "apply" ? pill.counts.added + pill.counts.changed + pill.counts.removed : 0;

  const skipped = pill?.kind === "apply" ? skippedCounts(pill.record) : { stale: 0, repeated: 0 };

  return (
    <>
      {highlight !== undefined && boxes.length > 0 ? (
        <ViewportPortal>
          {boxes.map((box) => (
            <div
              key={`${highlight.key}-${box.id}`}
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute top-(--y) left-(--x) z-10 h-(--h) w-(--w) rounded-3xl ring-2 ring-selection transition-opacity duration-500 ease-out motion-reduce:transition-none",
                highlight.fading ? "motion-safe:opacity-0" : "opacity-100",
              )}
              style={{
                "--x": `${box.x}px`,
                "--y": `${box.y}px`,
                "--w": `${box.w}px`,
                "--h": `${box.h}px`,
              }}
            />
          ))}
        </ViewportPortal>
      ) : null}
      {pill === undefined || outdated ? null : (
        <Panel position="bottom-center" className="pointer-events-none">
          <div className="pointer-events-auto flex items-center gap-1.5 rounded-full border bg-background py-1 pr-1 pl-3.5 text-xs shadow-md">
            {pill.kind === "apply" ? (
              <>
                <span>
                  {t.changed(total)}
                  {skipped.stale > 0 ? ` · ${t.skipped(skipped.stale)}` : null}
                  {skipped.repeated > 0 ? ` · ${t.repeated(skipped.repeated)}` : null}
                </span>
                <Button
                  variant="soft"
                  pill
                  size="xs"
                  disabled={undoing}
                  onClick={() => void undo(pill.record.feedback)}
                >
                  {undoing ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <Undo2Icon data-icon="inline-start" />
                  )}
                  {t.undo}
                </Button>
              </>
            ) : (
              <span>
                {t.undone}
                {pill.skipped > 0 ? ` · ${t.undoSkipped(pill.skipped)}` : null}
              </span>
            )}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t.dismiss}
              title={t.dismiss}
              onClick={() =>
                setTransient(itemKey, (current) =>
                  current.pill === undefined ? current : { ...current, pill: undefined },
                )
              }
            >
              <XIcon />
            </Button>
          </div>
        </Panel>
      )}
    </>
  );
}
