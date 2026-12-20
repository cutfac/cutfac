import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudCheckIcon,
  Columns2Icon,
  GitBranchIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

import type { PlanVersion } from "../../../../src/core/planning.ts";
import { useMessages } from "../../i18n/index.ts";
import { validOutline } from "../../lib/creative.ts";
import { draftStatus, saveVersionLabel } from "../../lib/draft-status.ts";
import { errorText, sendFailed } from "../../lib/notify.ts";
import { workingRow } from "../../lib/row-meta.ts";
import { compareShots, timeline, validPlan, productionRequest } from "../../lib/storyboard.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { CompareBoards, PlanPreview } from "./plan-preview.tsx";
import { usePlanning } from "./planning-context.ts";
import { useStoryInteraction } from "./story-interaction.tsx";

function ancestry(versions: readonly PlanVersion[], leaf: PlanVersion) {
  const steps = [leaf];
  const seen = new Set<string>();
  let next = leaf.parent;

  while (next && !seen.has(next)) {
    seen.add(next);
    const previous = versions.find((v) => v.id === next);

    if (!previous) break;

    if (!steps.some((step) => step.value.kind === previous.value.kind)) steps.unshift(previous);
    next = previous.parent;
  }

  return steps;
}

export function PlanningBar() {
  const t = useMessages().creative;
  const { page, save, writer, show, select, disabled } = usePlanning()!;
  const [compare, setCompare] = useState(false);
  const { state, dispatch } = useStoryInteraction();

  function openCompare() {
    if (state.matches({ ready: "playing" })) dispatch({ type: "cancel" });
    setCompare(true);
  }

  const version = page.version!;
  const { current, versions } = page.book;
  const sameStage = versions.filter((v) => v.value.kind === version.value.kind);
  const number = versions.indexOf(version) + 1;
  const active = current === version.id || workingRow(page.book) === version.id;
  const dirty = !!page.saved && page.kind !== "ideas";

  const valid =
    (page.kind !== "board" || validPlan(page.plan)) &&
    (page.kind !== "outline" || validOutline(page.outline));

  const error =
    save === "idle" || save === "saving" || save === "saved" ? undefined : errorText(save.error);

  const waiting = save === "saving";
  const canCompare = sameStage.length > 1 || dirty;
  const latest = versions.at(-1);

  const changed =
    page.kind === "board"
      ? compareShots(page.base.shots, page.plan.shots).filter((row) => row.changed).length
      : 0;

  const status = draftStatus({
    saving: waiting,
    error: error !== undefined,
    dirty,
    changed,
    nextVersion: versions.length + 1,
    t,
  });

  const arrived = latest && latest !== version && latest.parent === version.id && !latest.manual;

  return (
    <div className="mb-1 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1">
      <nav
        className="mr-auto flex min-w-0 items-center gap-0.5 text-xs text-muted-foreground"
        aria-label={t.history}
      >
        {ancestry(versions, version).map((v) =>
          v.id === version.id ? (
            <span
              key={v.id}
              className="inline-flex items-center gap-1.5 px-1 font-medium text-foreground"
              aria-current="step"
            >
              {t[v.value.kind]}
              <span className="text-muted-foreground tabular-nums">{t.version(number)}</span>
              {active && <CheckIcon className="size-3 text-brand" aria-label={t.current} />}
            </span>
          ) : (
            <span className="inline-flex items-center" key={v.id}>
              <Button size="xs" variant="quiet" onClick={() => show(v)}>
                {t[v.value.kind]}
              </Button>
              <ChevronRightIcon className="size-3" />
            </span>
          ),
        )}
      </nav>
      {arrived && (
        <Button size="xs" variant="soft" title={t.waitLater} onClick={() => show(latest)}>
          {t.revised}
        </Button>
      )}
      {error ? (
        <span
          role="alert"
          className="flex max-w-full flex-wrap items-center gap-1 text-xs text-muted-foreground"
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
      ) : (
        <output
          className="inline-flex items-center gap-1 text-xs text-muted-foreground"
          title={status.text}
        >
          {waiting ? <Spinner className="size-3" /> : <CloudCheckIcon className="size-3.5" />}
          <span className="hidden lg:inline">{status.text}</span>
        </output>
      )}
      {canCompare && !error && (
        <Button size="xs" variant="quiet" disabled={waiting} onClick={openCompare}>
          <Columns2Icon />
          {t.compare}
        </Button>
      )}
      {dirty && !error && !waiting && <DiscardDraft />}
      {dirty && !error ? (
        <Button
          variant="outline"
          size="xs"
          disabled={waiting || disabled || !valid}
          title={status.hint}
          onClick={() => void select("checkpoint")}
        >
          <GitBranchIcon />
          {status.action}
        </Button>
      ) : (
        !active &&
        !error && (
          <Button
            size="xs"
            variant="outline"
            disabled={disabled || waiting}
            onClick={() => void select("select")}
          >
            {t.currentVersion}
          </Button>
        )
      )}
      {compare && (
        <CompareVersions versions={sameStage} version={version} close={() => setCompare(false)} />
      )}
    </div>
  );
}

function DiscardDraft({ local = false }: { local?: boolean }) {
  const [open, setOpen] = useState(false);
  const { writer, select, disabled } = usePlanning()!;
  const view = useCanvasWindow();
  const t = useMessages().creative;

  function discard() {
    setOpen(false);

    if (local) void writer.refresh().catch(sendFailed);
    else void select("discard");
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        disabled={disabled}
        title={local ? t.reload : t.discardEdits}
        aria-label={local ? t.reload : t.discardEdits}
        render={
          local ? <Button variant="quiet" size="icon-xs" /> : <Button variant="quiet" size="xs" />
        }
      >
        <RotateCcwIcon />
        {!local && t.discardEdits}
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
  const nextVersion = page.book.versions.length + 1;
  const rightAction = right !== version ? saveVersionLabel(t, nextVersion) : t.currentVersion;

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
                  <CheckIcon className="size-3 text-brand" />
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
