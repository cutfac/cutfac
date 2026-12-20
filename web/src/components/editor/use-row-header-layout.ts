import { Option } from "effect";

import { rowOf, type CanvasRow, type PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { runningAdopt } from "../../lib/adopt.ts";
import type { Concept } from "../../lib/storyboard.ts";
import { rowHeaderLayout, type HeaderLayout } from "./canvas-row-layout.ts";
import type { CreativePage } from "./creative-page.ts";
import { usePlanning } from "./planning-context.ts";

export interface RowHeaderLayoutParams {
  readonly kind: "active" | "inactive" | "temp";
  readonly row: CanvasRow | undefined;
  readonly plan: Concept | undefined;
  readonly working: boolean;
  readonly viewing: boolean;
  readonly versionId: string | undefined;
  readonly changed: readonly string[];
  readonly originBadge: string | undefined;
  readonly missing: { readonly count: number; readonly from: { readonly id: string } } | undefined;
  readonly rowWidth: number;
  readonly zoom: number;
  readonly titleFont: number;
  readonly forceControlsToolbar: boolean;
  readonly total: number;
  readonly versionLabel: string | undefined;
  readonly place: boolean;
}

export interface RowHeaderLayoutState {
  readonly layout: HeaderLayout;
  readonly applying: readonly number[] | undefined;
  readonly applyVisible: boolean;
  readonly missing: { readonly count: number; readonly fromLabel: string } | undefined;
  readonly selectWorking: (() => void) | undefined;
  readonly showToolbar: boolean;
}

function chipCount(
  feedback: Parameters<typeof runningAdopt>[0],
  canvas: PlanningCanvas,
  page: CreativePage,
  row: CanvasRow,
): number {
  return feedback.filter((entry) => {
    const creative = entry.creative;

    if (creative?.kind !== "produce") return false;

    return Option.getOrUndefined(rowOf(canvas, page.book.versions, creative))?.id === row.id;
  }).length;
}

export function useRowHeaderLayout(params: RowHeaderLayoutParams): RowHeaderLayoutState {
  const messages = useMessages();
  const { canvas, page, item, select } = usePlanning()!;
  const c = messages.canvas;
  const cr = messages.creative;
  const shots = params.plan?.shots ?? [];
  const painted = shots.filter((shot) => shot.frame).length;

  const running =
    params.versionId === undefined
      ? undefined
      : Option.getOrUndefined(runningAdopt(item.doc.feedback, params.versionId));

  const applying =
    running === undefined
      ? undefined
      : running.shots.flatMap((shotId) => {
          const index = shots.findIndex((shot) => shot.id === shotId);

          return index < 0 ? [] : [index + 1];
        });

  const applyVisible =
    applying === undefined && params.versionId !== undefined && params.changed.length > 0;

  const selectWorking =
    params.viewing && params.versionId !== undefined
      ? () => {
          if (page.saved !== undefined && page.kind === "board") void select("checkpoint");
          else void select("select", params.versionId);
        }
      : undefined;

  const missingInput = params.missing;

  const fromIndex =
    missingInput === undefined
      ? -1
      : page.book.versions.findIndex((v) => v.id === missingInput.from.id);

  const missing =
    params.missing !== undefined && fromIndex >= 0
      ? { count: params.missing.count, fromLabel: cr.version(fromIndex + 1) }
      : undefined;

  const chips =
    params.row === undefined ? 0 : chipCount(item.doc.feedback, canvas, page, params.row);

  const layout = rowHeaderLayout({
    width: params.rowWidth * Math.min(1, params.zoom),
    zoom: params.zoom,
    titleFont: params.titleFont,
    grip: params.row !== undefined,
    forceControlsToolbar: params.forceControlsToolbar,
    texts: {
      originBadge: params.originBadge,
      tempLabel: params.kind === "temp" ? c.tempRow : undefined,
      workingLabel: params.working ? cr.current : undefined,
      viewingLabel: params.viewing ? c.viewing(params.versionLabel) : undefined,
      applyingLabel: applying === undefined ? undefined : c.applyingCuts(applying),
      applyLabel: applyVisible ? c.applyRowChanges(params.changed.length) : undefined,
      applyCompactLabel: applyVisible ? c.applyRowChangesShort(params.changed.length) : undefined,
      workingRowLabel:
        params.viewing && params.versionId !== undefined ? cr.currentVersion : undefined,
      missingLabel:
        missing === undefined ? undefined : c.missingEdits(missing.count, missing.fromLabel),
      bringOverLabel: missing === undefined ? undefined : c.bringOver,
      placeLabel: params.place ? c.placeOnCanvas : undefined,
      duplicateLabel: params.row === undefined ? undefined : c.duplicateRow,
      removeLabel: params.row === undefined ? undefined : c.removeRow,
      statsLabel: [
        ...(params.kind === "inactive"
          ? [`${params.total}${messages.story.seconds} · ${shots.length}${messages.story.shots}`]
          : []),
        ...(painted > 0 ? [`${messages.story.color} ${painted}/${shots.length}`] : []),
      ].join("  "),
      versionLabel: params.viewing ? undefined : params.versionLabel,
      chips: Array.from({ length: chips }, () => 148),
    },
  });

  return {
    layout,
    applying,
    applyVisible,
    missing,
    selectWorking,
    showToolbar:
      params.forceControlsToolbar || layout.controls === "toolbar" || layout.extras === "toolbar",
  };
}
