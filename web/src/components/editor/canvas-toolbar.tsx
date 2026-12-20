import { useReactFlow, useViewportStore } from "@xyflow/react";
import {
  ChevronDownIcon,
  Columns2Icon,
  FileIcon,
  FolderIcon,
  ImageIcon,
  PaletteIcon,
  StickyNoteIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import { rowsOf } from "../../../../src/core/planningCanvas.ts";
import type { AgentChoice } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { Concept } from "../../lib/storyboard.ts";
import {
  defaultItemSize,
  itemSize,
  placeFreeItem,
  rowSize,
  temporaryRowPlace,
} from "./canvas-board.ts";
import { rowPlan } from "./canvas-data.ts";
import { CanvasExit } from "./canvas-window.tsx";
import { FilmRowButton } from "./film-row-button.tsx";
import { usePlanning } from "./planning-context.ts";

interface Props {
  shown: Concept;
  total: number;
  count: number;
  painted: number;
  valid: boolean;
  locked: boolean;
  layoutLocked: boolean;
  styleFrames: boolean;
  comparing: boolean;
  compareKind?: "mine" | "agent";
  updated: boolean;
  submitting: boolean;
  previewing: boolean;
  agent: AgentChoice;
  onTitle: (title: string) => void;
  onStyleFrames: () => void;
  onToggleCompare: () => void;
  handoff: () => void;
  make: () => void;
  close: () => void;
}

export function CanvasToolbar({
  shown,
  total,
  count,
  painted,
  valid,
  locked,
  layoutLocked,
  styleFrames,
  comparing,
  compareKind,
  updated,
  submitting,
  previewing,
  agent,
  onTitle,
  onStyleFrames,
  onToggleCompare,
  handoff,
  make,
  close,
}: Props) {
  const t = useMessages().story;
  const c = useMessages().creative;
  const labels = useMessages().canvas;
  const { composer } = useMessages();

  const {
    sendOps,
    references,
    canvas,
    page,
    making,
    item: detail,
    requestNoteFocus,
  } = usePlanning()!;

  const flow = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);

  const sorted = references.toSorted(
    (a, b) => Number(b.kind === "image") - Number(a.kind === "image"),
  );

  function occupiedRects() {
    const rects = canvas.items.map((item) => {
      if (item.kind === "row") {
        const plan =
          item.version === page.key && page.kind === "board"
            ? page.plan
            : rowPlan(page.book, item.version);

        const size = rowSize(plan?.shots.length ?? 0);

        return { x: item.x, y: item.y, width: size.width, height: size.height };
      }

      const size = itemSize(item);

      return { x: item.x, y: item.y, width: size.width, height: size.height };
    });

    if (page.kind === "board" && !rowsOf(canvas).some((row) => row.version === page.key)) {
      const place = temporaryRowPlace(canvas.items);
      const size = rowSize(page.plan.shots.length);

      rects.push({ x: place.x, y: place.y, width: size.width, height: size.height });
    }

    return rects;
  }

  function placeNew(kind: "note" | "reference") {
    const at = placeFreeItem(
      flow.getViewport(),
      { width, height },
      defaultItemSize(kind),
      occupiedRects(),
    );

    return { x: Math.round(at.x), y: Math.round(at.y) };
  }

  function addNote() {
    const at = placeNew("note");
    const id = crypto.randomUUID();

    requestNoteFocus(id);
    void sendOps([
      {
        op: "add",
        item: { id, kind: "note", x: at.x, y: at.y, text: "" },
      },
    ]);
  }

  function addReference(path: string) {
    const at = placeNew("reference");

    void sendOps([
      {
        op: "add",
        item: { id: crypto.randomUUID(), kind: "reference", x: at.x, y: at.y, path },
      },
    ]);
  }

  const compareLabel = comparing
    ? compareKind === undefined
      ? t.after
      : labels.backToNow
    : compareKind === "mine"
      ? labels.compareMine
      : compareKind === "agent"
        ? labels.compareAgent
        : t.compare;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Input
        className="min-w-24 flex-1"
        aria-label={t.name}
        value={shown.title}
        title={shown.why}
        disabled={locked}
        onChange={(e) => onTitle(e.target.value)}
      />
      <span className="px-1 text-xs text-muted-foreground tabular-nums">
        {total}
        {t.seconds} · {count}
        {t.shots}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={layoutLocked}
        title={labels.note}
        aria-label={labels.note}
        onClick={addNote}
      >
        <StickyNoteIcon />
        {labels.note}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={layoutLocked}
          title={labels.references}
          aria-label={labels.references}
          render={<Button size="sm" variant="outline" />}
        >
          <ImageIcon />
          {labels.references}
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-64">
          {sorted.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">{labels.noReferences}</p>
          ) : (
            sorted.map((reference) => (
              <DropdownMenuItem key={reference.path} onClick={() => addReference(reference.path)}>
                {reference.dir ? (
                  <FolderIcon />
                ) : reference.kind === "image" ? (
                  <ImageIcon />
                ) : (
                  <FileIcon />
                )}
                <span className="truncate">{reference.name}</span>
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <FilmRowButton item={detail} />
      <Button
        size="sm"
        variant={styleFrames ? "secondary" : "outline"}
        disabled={locked || !valid}
        title={t.colorHint}
        onClick={onStyleFrames}
      >
        <PaletteIcon />
        {t.color}
        {painted > 0 && (
          <span className="text-xs tabular-nums">
            {painted}/{count}
          </span>
        )}
      </Button>
      {updated && (
        <Button
          size="sm"
          variant={comparing ? "secondary" : "ghost"}
          aria-pressed={comparing}
          disabled={submitting || previewing}
          onClick={onToggleCompare}
        >
          <Columns2Icon />
          {compareLabel}
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        disabled={locked || !valid}
        title={c.handoff}
        onClick={handoff}
      >
        {labels.makeWithRequest}
      </Button>
      <Button size="sm" disabled={locked || !valid || making} title={c.handoff} onClick={make}>
        {making ? (
          <>
            <Spinner />
            {labels.making}
          </>
        ) : agent === "queue" ? (
          composer.queue
        ) : painted ? (
          t.colorMake
        ) : (
          c.make
        )}
      </Button>
      <CanvasExit close={close} />
    </div>
  );
}
