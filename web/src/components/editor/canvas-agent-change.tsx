import { Panel, ViewportPortal } from "@xyflow/react";
import { Option } from "effect";
import { Undo2Icon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import type { CanvasChangeRecord } from "../../../../src/core/canvasChange.ts";
import { canvasLayout } from "../../../../src/core/canvasLayout.ts";
import { api } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  canvasChangeSeenFor,
  latestCanvasChangeEvent,
  type CanvasChangeCounts,
  type CanvasChangeSeenStore,
} from "../../lib/canvas-change.ts";
import { sendFailed } from "../../lib/notify.ts";
import { usePlanning } from "./planning-context.ts";

const HIGHLIGHT_MS = 2000;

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
    }
  | { readonly kind: "undone"; readonly skipped: number };

export function CanvasAgentChange() {
  const t = useMessages().canvasChange;
  const { page, item, writer } = usePlanning()!;
  const changes = page.book.canvasChanges;
  const itemKey = `${item.id}:${item.doc.created ?? ""}`;
  const [highlight, setHighlight] = useState<Highlight>();
  const [pill, setPill] = useState<Pill>();
  const [undoing, setUndoing] = useState(false);
  const nextKey = useRef(0);

  const timers = useRef<{
    fade?: ReturnType<typeof setTimeout>;
    clear?: ReturnType<typeof setTimeout>;
    done?: ReturnType<typeof setTimeout>;
  }>({});

  useEffect(() => {
    const result = canvasChangeSeenFor(seenByItem, itemKey, changes);
    const latest = latestCanvasChangeEvent(result.events);

    if (Option.isNone(latest)) return;
    const event = latest.value;
    const key = nextKey.current++;

    clearTimeout(timers.current.fade);
    clearTimeout(timers.current.clear);
    setHighlight({ key, ids: event.ids, fading: false });
    timers.current.fade = setTimeout(
      () =>
        setHighlight((current) => (current?.key === key ? { ...current, fading: true } : current)),
      HIGHLIGHT_MS - FADE_MS,
    );
    timers.current.clear = setTimeout(
      () => setHighlight((current) => (current?.key === key ? undefined : current)),
      HIGHLIGHT_MS,
    );

    if (event.kind === "apply") {
      clearTimeout(timers.current.done);
      setUndoing(false);
      setPill({ kind: "apply", record: event.record, counts: event.counts });

      return;
    }

    setUndoing(false);
    setPill({ kind: "undone", skipped: event.counts.skipped });
    clearTimeout(timers.current.done);
    timers.current.done = setTimeout(
      () => setPill((current) => (current?.kind === "undone" ? undefined : current)),
      UNDONE_MS,
    );
  }, [changes, itemKey]);

  useEffect(
    () => () => {
      clearTimeout(timers.current.fade);
      clearTimeout(timers.current.clear);
      clearTimeout(timers.current.done);
    },
    [],
  );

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
      {pill === undefined ? null : (
        <Panel position="bottom-center" className="pointer-events-none">
          <div className="pointer-events-auto flex items-center gap-1.5 rounded-full border bg-background py-1 pr-1 pl-3.5 text-xs shadow-md">
            {pill.kind === "apply" ? (
              <>
                <span>
                  {t.changed(total)}
                  {pill.counts.skipped > 0 ? ` · ${t.skipped(pill.counts.skipped)}` : null}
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
              onClick={() => setPill(undefined)}
            >
              <XIcon />
            </Button>
          </div>
        </Panel>
      )}
    </>
  );
}
