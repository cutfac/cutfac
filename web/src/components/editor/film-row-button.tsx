import { Option } from "effect";
import { FilmIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { LiveComposition } from "../../../../src/core/composition.ts";
import type { FilmRowRequest } from "../../../../src/core/filmRowSchema.ts";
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
import { newestPlanning } from "../../lib/creative.ts";
import { productionFor, type Production } from "../../lib/cut-lineage.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { filmRowShots } from "../../lib/film-row.ts";
import { itemStore } from "../../lib/item-store.ts";
import { sendFailed } from "../../lib/notify.ts";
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
import { editorOn, landResult } from "./open-editor.ts";
import { navigation, stillAt } from "./pick-identity.ts";
import { usePlanning } from "./planning-context.ts";
import { focusRowOnOpen } from "./story-viewport.ts";

interface ActiveRow {
  readonly key: string;
  readonly count: number;
}

interface FilmRowOptions {
  readonly live?: LiveComposition | undefined;
  readonly editing?: boolean | undefined;
  readonly merging?: boolean | undefined;
  readonly previewing?: boolean | undefined;
  readonly setItem?: ((item: ItemDetail) => void) | undefined;
}

function sizedItems(
  book: Planning | undefined,
  canvas: PlanningCanvas,
  active: ActiveRow | undefined,
): SizedItem[] {
  return canvas.items.map((item) => {
    if (item.kind !== "row") return { id: item.id, x: item.x, y: item.y, ...itemSize(item) };

    const count =
      active !== undefined && item.version === active.key
        ? active.count
        : book === undefined
          ? 0
          : (rowPlan(book, item.version)?.shots.length ?? 0);

    return { id: item.id, x: item.x, y: item.y, ...rowSize(count) };
  });
}

function placeRow(
  book: Planning | undefined,
  canvas: PlanningCanvas,
  active: ActiveRow | undefined,
  production: Production,
): DuplicatePlacement {
  const creative = production.feedback.creative;

  const row =
    creative === undefined
      ? undefined
      : Option.getOrUndefined(rowOf(canvas, book?.versions ?? [], creative));

  if (row === undefined) return { place: temporaryRowPlace(canvas.items), moves: [] };

  const count =
    active !== undefined && row.version === active.key
      ? active.count
      : book === undefined
        ? production.plan.shots.length
        : (rowPlan(book, row.version)?.shots.length ?? production.plan.shots.length);

  const source: SizedItem = { id: row.id, x: row.x, y: row.y, ...rowSize(count) };

  return duplicatePlace(sizedItems(book, canvas, active), source);
}

export function useDeriveFilmRow(item: ItemDetail, options: FilmRowOptions = {}) {
  const labels = useMessages().canvas;
  const planning = usePlanning();
  const composition = useComposition(item.id);
  const session = useEditorSession();
  const [, pick] = useSessionField("storyPick");
  const [working, setWorking] = useState(false);
  const [conflict, setConflict] = useState<string | undefined>(undefined);
  const running = useRef(false);
  const retryRows = useRef(new Map<string, string>());
  const detach = useCanvasDetach();
  const { live, editing, merging, previewing, setItem } = options;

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
      editing: editing === true,
      merging: merging === true,
      previewing: previewing === true,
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
      film === undefined ||
      revision === undefined ||
      production === undefined
    )
      return;

    const content = production;
    const key = `${content.feedback.id}\u0000${revision}`;
    const rowId = retryRows.current.get(key) ?? crypto.randomUUID();
    const asked = navigation(session);
    const begun = editorOn(session);
    const begunApart = detach?.isDetached() === true;

    retryRows.current.set(key, rowId);
    running.current = true;
    setWorking(true);

    try {
      const check = await getStyleCheck(item.id, content.feedback.id).catch(() => null);
      const shots = filmRowShots(film, content, check, labels.sceneName);

      let placement: DuplicatePlacement;

      if (planning !== undefined) {
        const book = await planning.settledBook();

        const active: ActiveRow | undefined =
          planning.page.kind === "board"
            ? { key: planning.page.key, count: planning.page.plan.shots.length }
            : undefined;

        placement = placeRow(book, canvasOf(book), active, content);
      } else {
        const book = item.planning;

        placement = placeRow(book, canvasOf(book ?? { versions: [] }), undefined, content);
      }

      const { place, moves } = placement;

      const request: FilmRowRequest = {
        production: content.feedback.id,
        revision,
        row: { id: rowId, x: place.x, y: place.y },
        ...(moves.length > 0 && {
          moves: moves.map((move) => ({ id: move.id, x: move.x, y: move.y })),
        }),
        title: labels.filmRowName,
        why: labels.filmRowWhyText,
        shots,
      };

      const store = itemStore(item.id, item);
      const { ticket, ifMatch } = store.snapshot(["planning"]);

      if (ifMatch.owner !== (item.doc.created ?? "")) return;
      const result = await deriveFilmRow(item.id, { ...request, ifMatch });
      const saved = (await store.acceptPlanning(ticket, result))?.planning;

      if (!saved) return;

      retryRows.current.delete(key);

      const version =
        rowsOf(canvasOf(saved)).find((row) => row.id === rowId)?.version ??
        saved.versions.at(-1)?.id;

      const row =
        version === undefined ? undefined : { id: content.feedback.id, index: 0, version };

      const show = () => {
        if (planning !== undefined) planning.writer.update(saved);
        else if (setItem !== undefined) {
          const current =
            session.item !== undefined &&
            session.item.id === item.id &&
            session.item.doc.created === item.doc.created
              ? session.item
              : item;

          setItem({ ...current, planning: newestPlanning(current.planning, saved) });
        }
      };

      // With a canvas window, closing it or picking another page meanwhile keeps what the user
      // chose. A docked canvas always opens the new row.
      const kept = () => (begunApart || detach?.isDetached() === true) && !stillAt(session, asked);

      landResult(session, begun, show, () =>
        row === undefined || kept()
          ? undefined
          : {
              needs: row,
              go: () => {
                if (kept()) return;
                focusRowOnOpen(item.id, rowNodeId(rowId));
                pick(row);

                if (planning === undefined) detach?.reveal();
              },
            },
      );
    } catch (error) {
      if (error instanceof FilmRowConflict) {
        retryRows.current.delete(key);
        setConflict(revision);
        composition.reload();
        toast.error(labels.filmRowChanged);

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
  setItem,
  size = "sm",
  variant = "outline",
  className,
}: {
  item: ItemDetail;
  live?: LiveComposition | undefined;
  editing?: boolean | undefined;
  merging?: boolean | undefined;
  previewing?: boolean | undefined;
  setItem?: ((item: ItemDetail) => void) | undefined;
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
    setItem,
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
