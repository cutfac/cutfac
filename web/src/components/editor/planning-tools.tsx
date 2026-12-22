import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudCheckIcon,
  GitBranchIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

import type { PlanVersion } from "../../../../src/core/planning.ts";
import { useMessages } from "../../i18n/index.ts";
import { validOutline } from "../../lib/creative.ts";
import { draftStatus } from "../../lib/draft-status.ts";
import { errorText, sendFailed } from "../../lib/notify.ts";
import { workingRow } from "../../lib/row-meta.ts";
import { compareShots, timeline, validPlan, productionRequest } from "../../lib/storyboard.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { CompareBoards, PlanPreview } from "./plan-preview.tsx";
import { usePlanning } from "./planning-context.ts";
import {
  PlanningBreadcrumb,
  usePlanningVersions,
  type PlanningVersions,
} from "./planning-version-menu.tsx";

export function PlanningBar() {
  const menu = usePlanningVersions();

  return (
    <div className="@container/bar mb-1 flex min-w-0 shrink-0 flex-nowrap items-center gap-2 overflow-x-auto whitespace-nowrap">
      <PlanningBreadcrumb menu={menu} />
      <PlanningActions menu={menu} />
    </div>
  );
}

function useSaveFlash(saved: boolean) {
  const [visible, setVisible] = useState(false);
  const previous = useRef(saved);

  useEffect(() => {
    const show = saved && !previous.current;
    previous.current = saved;
    setVisible(show);

    if (!show) return;
    const timer = setTimeout(() => setVisible(false), 2000);

    return () => clearTimeout(timer);
  }, [saved]);

  return saved && visible;
}

export function PlanningActions({
  menu,
  previewing = false,
  labelClassName = "@max-2xl/bar:sr-only",
}: {
  menu: PlanningVersions;
  previewing?: boolean;
  labelClassName?: string;
}) {
  const { creative: t, canvasBar } = useMessages();
  const { page, save, writer, show, select, disabled } = usePlanning()!;
  const { version, dirty, compare, sameStage, close, error } = menu;
  const saved = useSaveFlash(save === "saved");

  if (!version) return null;

  const valid =
    (page.kind !== "board" || validPlan(page.plan)) &&
    (page.kind !== "outline" || validOutline(page.outline));

  const waiting = save === "saving";
  const latest = page.book.versions.at(-1);

  const changed =
    page.kind === "board"
      ? compareShots(page.base.shots, page.plan.shots).filter((row) => row.changed).length
      : 0;

  const status = draftStatus({
    saving: waiting,
    error: error !== undefined,
    dirty,
    changed,
    t,
  });

  const arrived = latest && latest !== version && latest.parent === version.id && !latest.manual;

  return (
    <>
      {arrived && (
        <Button size="xs" variant="soft" title={t.waitLater} onClick={() => show(latest)}>
          {t.revised}
        </Button>
      )}
      {error !== undefined ? (
        <span
          role="alert"
          className="flex items-center gap-1 text-xs text-muted-foreground select-text"
          title={error}
        >
          <TriangleAlertIcon className="size-3.5" />
          {status.text}
          <Button size="xs" variant="outline" onClick={() => void writer.flush().catch(sendFailed)}>
            {t.retrySave}
          </Button>
          {valid && page.kind !== "ideas" && (
            <Button size="xs" variant="soft" onClick={() => void select("fork")}>
              {t.fork}
            </Button>
          )}
          <DiscardDraft local />
        </span>
      ) : !previewing ? (
        <>
          {(waiting || saved) && (
            <output className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              {waiting ? <Spinner className="size-3" /> : <CloudCheckIcon className="size-3.5" />}
              {waiting ? status.text : canvasBar.saved}
            </output>
          )}
          {dirty && (
            <>
              <span className="text-xs text-muted-foreground tabular-nums">
                {changed ? canvasBar.edits(changed) : t.edited}
              </span>
              <Button
                variant="outline"
                size="xs"
                disabled={waiting || disabled || !valid}
                aria-label={status.action}
                title={status.hint}
                onClick={() => void select("checkpoint")}
              >
                <GitBranchIcon />
                <span className={labelClassName}>{status.action}</span>
              </Button>
              {!waiting && <DiscardDraft labelClassName={labelClassName} />}
            </>
          )}
        </>
      ) : null}
      {compare && <CompareVersions versions={sameStage} version={version} close={close} />}
    </>
  );
}

function DiscardDraft({
  local = false,
  labelClassName,
}: {
  local?: boolean;
  labelClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const { page, writer, select, disabled } = usePlanning()!;
  const view = useCanvasWindow();
  const t = useMessages().creative;

  function discard() {
    setOpen(false);

    if (local) void writer.refresh().catch(sendFailed);
    else void select("discard", page.key, asked);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setAsked(page.saved?.token ?? null);
        setOpen(next);
      }}
    >
      <DialogTrigger
        disabled={disabled}
        title={local ? t.reload : t.discardEdits}
        aria-label={local ? t.reload : t.discardEdits}
        render={
          local ? <Button variant="quiet" size="icon-xs" /> : <Button variant="quiet" size="xs" />
        }
      >
        <RotateCcwIcon />
        {!local && <span className={labelClassName}>{t.discardEdits}</span>}
      </DialogTrigger>
      {open && (
        <DialogContent container={view.document.body}>
          <DialogTitle>{t.discardTitle}</DialogTitle>
          <p className="text-muted-foreground">{local ? t.discardHint : t.discardSaved}</p>
          <div className="flex justify-end gap-2">
            <Button variant="quiet" onClick={() => setOpen(false)}>
              {t.cancel}
            </Button>
            <Button variant="destructive" disabled={disabled} onClick={discard}>
              {t.discard}
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}

function CompareVersions({
  versions,
  version,
  close,
}: {
  versions: PlanVersion[];
  version: PlanVersion;
  close: () => void;
}) {
  const { page, select, disabled, save } = usePlanning()!;
  const t = useMessages().creative;
  const view = useCanvasWindow();
  const draft = page.saved?.value;

  const candidates = versions.filter(
    (v) => v.id !== version.id || (draft && draft.kind !== "ideas"),
  );

  const [index, setIndex] = useState(() => {
    const previous = candidates.findIndex(
      (v) => v.id === (draft && draft.kind !== "ideas" ? version.id : version.parent),
    );

    return previous >= 0 ? previous : Math.max(0, candidates.length - 1);
  });

  const other = candidates[index] ?? candidates.at(-1);

  if (!other) return null;
  const number = (v: PlanVersion) => t.version(page.book.versions.indexOf(v) + 1);

  const right: PlanVersion =
    draft && draft.kind !== "ideas" ? { ...version, value: draft } : version;

  const pair = [other, right];
  const copy = page.book.drafts.some((d) => d.base === other.id && d.value.kind !== "ideas");

  const valid =
    (page.kind !== "outline" || validOutline(page.outline)) &&
    (page.kind !== "board" || validPlan(page.plan));

  const leftAction = copy ? t.copyVersion : t.currentVersion;
  const rightAction = right !== version ? t.saveVersion : t.currentVersion;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        container={view.document.body}
        className="max-h-[88dvh] grid-rows-[auto_auto_minmax(0,1fr)] sm:max-w-5xl"
      >
        <DialogTitle>{t.compare}</DialogTitle>
        <div className="grid grid-cols-2 gap-3">
          {pair.map((v, i) => (
            <div key={i} className="flex flex-wrap items-center gap-1">
              {i === 0 && candidates.length > 1 && (
                <>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t.previousVersion}
                    onClick={() => setIndex((index + candidates.length - 1) % candidates.length)}
                  >
                    <ChevronLeftIcon />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t.nextVersion}
                    onClick={() => setIndex((index + 1) % candidates.length)}
                  >
                    <ChevronRightIcon />
                  </Button>
                </>
              )}
              <strong className="truncate text-sm">
                {i === 1 && right !== version ? t.myEdits : number(v)}
              </strong>
              {i === 0 && other.id === version.parent && (
                <span className="text-xs text-muted-foreground">
                  {t.compareBase(number(version))}
                </span>
              )}
              {i === 1 &&
              right === version &&
              (v.id === page.book.current || v.id === workingRow(page.book)) ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <CheckIcon className="size-3" />
                  {t.current}
                </span>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={disabled || save === "saving" || (i === 1 && !valid)}
                  onClick={() => {
                    close();

                    if (i === 0) void select("select", v.id);
                    else if (right !== version) void select("checkpoint");
                    else void select("select");
                  }}
                >
                  {i === 0 ? leftAction : rightAction}
                </Button>
              )}{" "}
            </div>
          ))}
        </div>
        <SelectionArea key={other.id} className="grid min-h-0 grid-cols-2 gap-3 overflow-y-auto">
          {other.value.kind === "board" && right.value.kind === "board" ? (
            <CompareBoards
              left={other.value.plan}
              right={right.value.plan}
              edit={
                page.kind === "board" && version.parent === other.id && right === version
                  ? page.edit
                  : undefined
              }
            />
          ) : (
            pair.map((v, i) => (
              <PlanPreview key={i} value={v.value} previous={pair[1 - i]!.value} />
            ))
          )}
        </SelectionArea>
      </DialogContent>
    </Dialog>
  );
}

export function ProductionDialog({ close }: { close: () => void }) {
  const t = useMessages();
  const view = useCanvasWindow();
  const { page, make, agent, disabled, making } = usePlanning()!;
  const [note, setNote] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string>();

  async function submit() {
    try {
      if (await make(note)) close();
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        initialFocus={field}
        container={view.document.body}
        className="max-h-[86dvh] overflow-y-auto"
      >
        <DialogTitle>{t.creative.customTitle}</DialogTitle>
        <p className="text-sm text-muted-foreground">{t.creative.customHint}</p>
        {page.kind === "board" && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-2xl bg-muted p-3 text-sm">
            <span className="mr-auto truncate">{page.plan.title}</span>
            <span className="tabular-nums">
              {timeline(page.plan.shots).at(-1)?.end}
              {t.story.seconds} · {page.plan.shots.length}
              {t.story.shots}
            </span>
          </div>
        )}
        {page.kind === "board" && (
          <details className="text-sm">
            <summary className="rounded-lg text-muted-foreground hover:text-foreground">
              {t.story.all}
            </summary>
            <SelectionArea className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap">
              {productionRequest(page.plan, t.story)}
            </SelectionArea>
          </details>
        )}
        <Textarea
          ref={field}
          rows={4}
          aria-label={t.creative.customNote}
          placeholder={t.creative.customNote}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onClick={close}>
            {t.creative.cancel}
          </Button>
          <Button disabled={disabled || making} onClick={() => void submit()}>
            {making ? (
              <>
                <Spinner />
                {t.canvas.making}
              </>
            ) : agent === "queue" ? (
              t.composer.queue
            ) : (
              t.creative.make
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
