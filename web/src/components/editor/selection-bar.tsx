import { Option } from "effect";
import { EllipsisIcon } from "lucide-react";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";

import { useMessages } from "../../i18n/index.ts";
import { adoptableCuts, runningAdopt } from "../../lib/adopt.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { sendFailed } from "../../lib/notify.ts";
import type { StorySend, StoryState } from "../../lib/story-machine.ts";
import { shotNumbers, timeline, type StoryTarget } from "../../lib/storyboard.ts";
import { requestAdopt, trimPromptAdopt, useAdoptFlow, useBoardFilm } from "./adopt-flow.tsx";
import { canTryAlternativeRow, createAlternativeRowFromCuts } from "./alternative-row.ts";
import { cutFiguresChip, selectionChip, selectionCounts, selectionItems } from "./canvas-data.ts";
import { canCombineCrossRowCuts, createMixedRowFromCuts, distinctRowCount } from "./mix-row.ts";
import { usePlanning } from "./planning-context.ts";
import { CanvasMenuContent } from "./planning-version-menu.tsx";

export function SelectionBar({
  state,
  dispatch,
  blocked,
}: {
  state: StoryState;
  dispatch: StorySend;
  blocked: boolean;
}) {
  const t = useMessages();
  const session = useEditorSession();
  const { page, canvas, item, disabled, forkRow, forkPrepared, forking, sendOps } = usePlanning()!;
  const { selection, items, text, ends, cuts } = state.context;
  const sending = state.matches("submitting");
  const film = useBoardFilm();
  const flow = useAdoptFlow(item.id);
  const shots = page.kind === "board" ? page.plan.shots : [];

  const adoptCuts =
    page.kind === "board" && page.version !== undefined
      ? Option.getOrUndefined(adoptableCuts(shots, selection, film))
      : undefined;

  const adoptKey =
    page.kind === "board" && adoptCuts !== undefined
      ? JSON.stringify(["prompt", adoptCuts, page.plan])
      : undefined;

  const loading = flow?.source === "prompt" && flow.key === adoptKey && flow.loading;

  useEffect(() => {
    trimPromptAdopt(item.id, adoptKey);
  }, [item.id, adoptKey]);

  if (page.kind !== "board" && page.kind !== "blank") return null;

  const running =
    selection && page.version
      ? Option.getOrUndefined(runningAdopt(item.doc.feedback, page.version.id))
      : undefined;

  const applying = running
    ? t.canvas.applyingCuts(
        shots.flatMap((shot, index) =>
          shot.id !== undefined && running.shots.includes(shot.id) ? [index + 1] : [],
        ),
      )
    : undefined;

  const canAdopt = adoptCuts !== undefined && !running;
  const adoptDisabled = sending || blocked || loading;

  function openAdopt() {
    if (!canAdopt || adoptDisabled || adoptKey === undefined) return;

    if (page.kind !== "board" || !page.version) return;

    requestAdopt(item.id, {
      key: adoptKey,
      source: "prompt",
      base: page.version.id,
      shots: adoptCuts,
      plan: page.plan,
    });
  }

  const inCut = cutFiguresChip(selection, items, t.canvasFigures.cutFigures);

  const chip =
    cuts.length > 0
      ? selectionChip(
          { notes: 0, references: 0, cuts: cuts.length, rows: distinctRowCount(cuts), figures: 0 },
          t.canvas.selection,
        )
      : items.length > 0
        ? selectionChip(
            selectionCounts(
              selectionItems(canvas, page.book, page.key, shots.length),
              items,
              selection?.selected.length ?? 0,
            ),
            t.canvas.selection,
          )
        : selection
          ? t.story.selection(shotNumbers(selection.selected))
          : "";

  const number = selection?.selected[0];

  const layers =
    number !== undefined && shots[number - 1]?.frame && selection?.subjects
      ? selection.subjects.split(" ").filter(Boolean)
      : [];

  const subjects = layers.length > 1 ? t.story.layerCount(layers.length) : selection?.subjects;

  const label = Option.getOrElse(inCut, () =>
    selection?.region ? `${chip} · ${t.story.region} ${subjects ?? ""}` : chip,
  );

  const color = selection?.styleFrames === true;
  const cut = number !== undefined && !ends.length;
  const locked = sending || disabled || !page.version || page.queued;
  const canAlternative = canTryAlternativeRow({ page, selection, items, ends });
  const variations = selection?.variants === 3;
  const canCombine = canCombineCrossRowCuts({ page, cuts, items, ends });
  const mixLocked = locked || blocked || forking;

  function combine() {
    if (mixLocked || !canCombine || page.kind !== "board") return;
    void createMixedRowFromCuts({
      page,
      canvas,
      item,
      cuts,
      forkPrepared,
      sendOps,
      session,
      titleSuffix: t.canvasSelect.mixSuffix,
    }).catch(sendFailed);
  }

  function tryAnother() {
    if (locked || forking || !canAlternative || page.kind !== "board" || !selection) return;

    return createAlternativeRowFromCuts({
      page,
      canvas,
      item,
      selection,
      forkRow,
      sendOps,
      session,
    }).catch(sendFailed);
  }

  const missing = shots.flatMap((shot, i) => (shot.frame ? [] : [i + 1]));
  const rest = missing.length > 0 && missing.length < shots.length;
  const scope = rest ? missing : shots.map((_, i) => i + 1);
  const [first, ...others] = scope;

  const offerScope =
    cut &&
    color &&
    !selection.region &&
    (selection.selected.length !== scope.length ||
      scope.some((n, i) => n !== selection.selected[i]));

  function switchTarget(target: StoryTarget) {
    dispatch({ type: "select", target, text });
  }

  function toggleColor() {
    if (!selection) return;
    const { styleFrames, variants: _, ...target } = selection;
    switchTarget(styleFrames ? target : { ...target, styleFrames: true });
  }

  function toggleVariations() {
    if (!selection || !canAlternative) return;
    const { styleFrames: _, variants, ...target } = selection;
    switchTarget(variants === 3 ? target : { ...target, variants: 3 });
  }

  return (
    <div className="flex min-h-8 w-fit max-w-full flex-wrap items-center gap-0.5 rounded-3xl bg-popover p-1 text-xs whitespace-nowrap text-muted-foreground shadow-md ring-1 ring-foreground/10">
      <span
        title={selection?.subjects ?? label}
        className="max-w-36 truncate px-2 font-medium text-foreground tabular-nums"
      >
        {label}
      </span>
      {selection && (
        <Button
          size="xs"
          variant={color ? "secondary" : "ghost"}
          aria-pressed={color}
          disabled={sending}
          title={t.story.colorHint}
          onClick={toggleColor}
        >
          {t.story.color}
        </Button>
      )}
      {cut && (
        <Button
          size="xs"
          variant="ghost"
          title={t.story.expand(number)}
          disabled={locked}
          onClick={() =>
            dispatch({
              type: "inspect",
              index: number - 1,
              ends: timeline(shots).map((b) => b.end),
            })
          }
        >
          {t.canvasSelect.inspect}
        </Button>
      )}
      {canAlternative && (
        <Button
          size="xs"
          variant={variations ? "secondary" : "ghost"}
          aria-pressed={variations}
          disabled={locked || forking}
          onClick={toggleVariations}
        >
          {t.canvasSelect.tryThree}
        </Button>
      )}
      {canCombine && (
        <Button size="xs" disabled={mixLocked} onClick={combine}>
          {t.canvasSelect.combineCuts}
        </Button>
      )}
      {canAlternative && (
        <Button
          size="xs"
          variant="ghost"
          disabled={locked || forking}
          onClick={() => void tryAnother()}
        >
          {t.canvasSelect.tryAnother}
        </Button>
      )}
      {(loading || applying) && (
        <output className="flex min-w-0 items-center gap-1 px-1" title={applying ?? t.adopt.action}>
          <Spinner />
          <span className="truncate">{applying ?? t.adopt.action}</span>
        </output>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon-xs" />}
          aria-label={t.canvasSelect.actions}
          title={t.canvasSelect.actions}
          disabled={sending}
        >
          <EllipsisIcon className="size-4" />
        </DropdownMenuTrigger>
        <CanvasMenuContent align="end">
          {canCombine && (
            <DropdownMenuItem disabled={mixLocked} onClick={combine}>
              {t.canvasSelect.combineCuts}
            </DropdownMenuItem>
          )}
          {canAlternative && (
            <DropdownMenuItem disabled={locked || forking} onClick={toggleVariations}>
              {t.canvasSelect.tryThree}
            </DropdownMenuItem>
          )}
          {canAlternative && (
            <DropdownMenuItem disabled={locked || forking} onClick={() => void tryAnother()}>
              {t.canvasSelect.tryAnother}
            </DropdownMenuItem>
          )}
          {canAdopt && (
            <DropdownMenuItem disabled={adoptDisabled} onClick={openAdopt}>
              {t.adopt.action}
            </DropdownMenuItem>
          )}
          {offerScope && first !== undefined && (
            <DropdownMenuItem
              onClick={() => switchTarget({ selected: [first, ...others], styleFrames: true })}
            >
              {rest ? t.story.colorRest(missing.length) : t.story.colorScope(shots.length)}
            </DropdownMenuItem>
          )}
          {cut && (
            <DropdownMenuItem
              disabled={locked}
              onClick={() => dispatch({ type: "edit", index: number - 1 })}
            >
              {t.story.edit}
            </DropdownMenuItem>
          )}
          {(canAdopt || cut || canCombine) && <DropdownMenuSeparator />}
          <DropdownMenuItem onClick={() => dispatch({ type: "cancel" })}>
            {t.composer.clear}
            <DropdownMenuShortcut>Esc</DropdownMenuShortcut>
          </DropdownMenuItem>
        </CanvasMenuContent>
      </DropdownMenu>
    </div>
  );
}
