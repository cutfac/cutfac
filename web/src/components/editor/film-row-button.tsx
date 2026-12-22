import { Option } from "effect";
import { FilmIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { LiveComposition } from "../../../../src/core/composition.ts";
import type { Planning } from "../../../../src/core/planning.ts";
import {
  canvasOf,
  rowOf,
  rowsOf,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import type { ItemDetail } from "../../api.ts";
import { FilmRowConflict, deriveFilmRow } from "../../api/film-row.ts";
import { getStyleCheck } from "../../api/styleCheck.ts";
import { useMessages } from "../../i18n/index.ts";
import { productionFor, type Production } from "../../lib/cut-lineage.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { filmRowShots } from "../../lib/film-row.ts";
import { itemStore } from "../../lib/item-store.ts";
import { sendFailed, STALE_WRITE_TOAST } from "../../lib/notify.ts";
import { writePlanning } from "../../lib/planning-lane.ts";
import {
  duplicatePlace,
  itemSize,
  rowSize,
  temporaryRowPlace,
  type DuplicatePlacement,
  type SizedItem,
} from "./canvas-board.ts";
import { rowPlan } from "./canvas-data.ts";
import { rowNodeId } from "./canvas-nodes.ts";
import { useCanvasDetach } from "./canvas-window.tsx";
import { useComposition } from "./composition.tsx";
import { filmRowButtonView } from "./film-row-block.ts";
import { landResult } from "./open-editor.ts";
import { usePlanning } from "./planning-context.ts";
import { focusRowOnOpen } from "./story-viewport.ts";
import { useVideoLock, videoLock } from "./video-lock.ts";

interface FilmRowOptions {
  readonly live?: LiveComposition | undefined;
  readonly editing?: boolean | undefined;
  readonly merging?: boolean | undefined;
  readonly previewing?: boolean | undefined;
}

function sizedItems(book: Planning, canvas: PlanningCanvas): SizedItem[] {
  return canvas.items.map((item) => {
    if (item.kind !== "row") return { id: item.id, x: item.x, y: item.y, ...itemSize(item) };

    const count = rowPlan(book, item.version)?.shots.length ?? 0;

    return { id: item.id, x: item.x, y: item.y, ...rowSize(count) };
  });
}

function placeRow(
  book: Planning,
  canvas: PlanningCanvas,
  production: Production,
): DuplicatePlacement & { readonly sourceRowId: string | undefined } {
  const creative = production.feedback.creative;

  const row =
    creative === undefined
      ? undefined
      : Option.getOrUndefined(rowOf(canvas, book.versions, creative));

  if (row === undefined)
    return { place: temporaryRowPlace(canvas.items), moves: [], sourceRowId: undefined };

  const count = rowPlan(book, row.version)?.shots.length ?? production.plan.shots.length;

  const source: SizedItem = { id: row.id, x: row.x, y: row.y, ...rowSize(count) };

  return { ...duplicatePlace(sizedItems(book, canvas), source), sourceRowId: row.id };
}

export function useDeriveFilmRow(item: ItemDetail, options: FilmRowOptions = {}) {
  const labels = useMessages().canvas;
  const planning = usePlanning();
  const composition = useComposition(item.id);
  const session = useEditorSession();
  const lock = useVideoLock();
  const [working, setWorking] = useState(false);
  const [conflict, setConflict] = useState<string | undefined>(undefined);
  const running = useRef(false);
  const retryRows = useRef(new Map<string, string>());
  const detach = useCanvasDetach();
  const { live, editing, merging, previewing } = options;

  const source =
    live !== undefined && live.revision !== conflict
      ? live
      : (composition.data ?? live ?? undefined);

  const film = source?.film;

  const production = useMemo(
    () =>
      film === undefined
        ? undefined
        : Option.getOrUndefined(productionFor(item.doc.feedback, item.history, film)),
    [film, item.doc.feedback, item.history],
  );

  const view = filmRowButtonView(
    {
      working,
      editing: editing === true || lock === "busy",
      merging: merging === true,
      previewing: previewing === true || lock === "previewing",
      film: film !== undefined,
      production: production !== undefined,
    },
    {
      hint: labels.filmRowHint,
      working: labels.filmRowWorking,
      busy: labels.filmRowBusy,
      previewing: labels.filmRowPreview,
      noFilm: labels.filmRowNoFilm,
      noProduction: labels.filmRowNoProduction,
    },
  );

  async function deriveRow() {
    const revision = source?.revision;

    if (
      running.current ||
      view.disabled ||
      videoLock(session) ||
      film === undefined ||
      revision === undefined ||
      production === undefined
    )
      return;

    const content = production;
    const key = `${content.feedback.id}\u0000${revision}`;
    const rowId = retryRows.current.get(key) ?? crypto.randomUUID();
    const { mayOpenRow } = session.navigation.capture(detach?.isDetached);

    retryRows.current.set(key, rowId);
    running.current = true;
    setWorking(true);

    try {
      const check = await getStyleCheck(item.id, content.feedback.id).catch(() => null);
      const shots = filmRowShots(film, content, check, labels.sceneName);

      const store = itemStore(item.id, item);

      if (planning) await planning.settledBook();
      else await store.settled();

      let sourceRowId: string | undefined;

      const saved = await writePlanning(
        item,
        (book, ifMatch, signal) => {
          const placement = placeRow(book, canvasOf(book), content);
          const { place, moves } = placement;

          sourceRowId = placement.sourceRowId;

          return deriveFilmRow(
            item.id,
            {
              production: content.feedback.id,
              revision,
              ifMatch,
              row: { id: rowId, x: place.x, y: place.y },
              ...(moves.length > 0 && { moves: moves.map(({ id, x, y }) => ({ id, x, y })) }),
              title: labels.filmRowName,
              why: labels.filmRowWhyText,
              shots,
            },
            signal,
          );
        },
        { canSend: () => !videoLock(session) },
      );

      if (!saved) return;

      retryRows.current.delete(key);

      const version = rowsOf(canvasOf(saved)).find((row) => row.id === rowId)?.version;

      if (version === undefined) return;
      const row = { id: content.feedback.id, index: 0, version };
      await landResult(item, () => {
        if (!mayOpenRow()) return;

        return {
          needs: row,
          go: () => {
            const companion = sourceRowId ?? planning?.activeRowId;
            focusRowOnOpen(
              item.id,
              rowNodeId(rowId),
              companion === undefined ? undefined : rowNodeId(companion),
            );
            session.follow(row);

            if (planning === undefined) detach?.reveal();
          },
        };
      });
    } catch (error) {
      if (error instanceof FilmRowConflict) {
        retryRows.current.delete(key);
        setConflict(revision);
        composition.reload();
        toast.error(labels.filmRowChanged, STALE_WRITE_TOAST);

        return;
      }

      sendFailed(error);
    } finally {
      running.current = false;
      setWorking(false);
    }
  }

  return { deriveRow, ...view };
}

export function FilmRowButton({
  item,
  live,
  editing,
  merging,
  previewing,
  size = "sm",
  variant = "outline",
  className,
}: {
  item: ItemDetail;
  live?: LiveComposition | undefined;
  editing?: boolean | undefined;
  merging?: boolean | undefined;
  previewing?: boolean | undefined;
  size?: "xs" | "sm";
  variant?: "ghost" | "outline";
  className?: string;
}) {
  const labels = useMessages().canvas;

  const { deriveRow, disabled, spinner, title } = useDeriveFilmRow(item, {
    live,
    editing,
    merging,
    previewing,
  });

  const button = (
    <Button
      size={size}
      variant={variant}
      className={className}
      disabled={disabled}
      title={title}
      aria-label={labels.filmRow}
      onClick={() => void deriveRow()}
    >
      {spinner ? (
        <>
          <Spinner />
          {labels.filmRowWorking}
        </>
      ) : (
        <>
          <FilmIcon />
          {labels.filmRow}
        </>
      )}
    </Button>
  );

  return disabled ? (
    <span className="inline-flex" title={title}>
      {button}
    </span>
  ) : (
    button
  );
}
