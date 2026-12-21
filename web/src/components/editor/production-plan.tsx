import { PanelsTopLeftIcon, ScanIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

import { clipSpan } from "../../../../src/core/clipSlice.ts";
import type { CreativeRequest } from "../../../../src/core/creative.ts";
import type { StyleCheckView } from "../../../../src/core/styleCheckSchema.ts";
import type { Feedback, ItemDetail } from "../../api.ts";
import { getStyleCheck } from "../../api/styleCheck.ts";
import { useMessages, type Messages } from "../../i18n/index.ts";
import { madeByProduction } from "../../lib/cut-lineage.ts";
import { cutPlaces } from "../../lib/cut-map.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import type { Beat } from "../../lib/storyboard.ts";
import { formatTime } from "../../lib/time.ts";
import { useCanvasDetach } from "./canvas-window.tsx";
import { PlanPreview } from "./plan-preview.tsx";
import type { RequestActions } from "./request-actions.ts";

function productionStatus(
  check: StyleCheckView | null | undefined,
  shotId: string,
  brokenInFilm: boolean,
  t: Messages["strip"],
) {
  const saved = check?.saved?.shots.find((entry) => entry.shot === shotId);

  if (saved === undefined) return undefined;

  if (brokenInFilm) return t.checkChanged;
  const current = check?.current.find((entry) => entry.shot === shotId);

  if (current === undefined) return undefined;

  if (current.state === "changed") return t.checkChanged;

  if (current.state === "matches") return t.checkMatches;

  return t.checkDiffers(
    Math.max(
      1,
      current.layers.reduce((sum, layer) => sum + layer.issues.length, 0),
    ),
  );
}

export function ProductionPlan({
  item,
  feedback,
  creative,
  actions,
}: {
  actions: Pick<RequestActions, "film" | "point" | "compare">;
  item: ItemDetail;
  feedback: Feedback;
  creative: CreativeRequest;
}) {
  const { creative: t, strip: s } = useMessages();
  const [open, setOpen] = useState(false);
  const [check, setCheck] = useState<StyleCheckView | null | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const [, pick] = useSessionField("storyPick");
  const detach = useCanvasDetach();
  const [history] = useSessionField("history");
  const [editing] = useSessionField("caption");
  const { plan, outline, ideas = [], base } = creative;
  const [first, ...rest] = ideas;
  const versions = item.planning?.versions ?? [];
  const version = versions.find((v) => v.id === base);
  const draft = item.planning?.drafts.find((d) => d.base === base);

  const files = new Set(
    item.history.versions
      .filter((v) => v.feedbackId === feedback.id && (v.cause === "edit" || v.cause === "original"))
      .map((v) => v.media),
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    getStyleCheck(item.id, feedback.id).then(
      (view) => {
        if (!cancelled) setCheck(view);
      },
      () => {
        if (!cancelled) setCheck(null);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [open, item.id, feedback.id]);

  function shotAction({ shot, number }: Beat) {
    const film = actions.film;

    if (
      !film ||
      !madeByProduction(item.doc.feedback, item.history, film, feedback.id) ||
      history ||
      editing
    )
      return null;

    const id = shot.id;
    const places = id === undefined ? { kind: "none" as const } : cutPlaces(film, id);
    const status = productionStatus(check, id ?? "", places.kind !== "one", s);

    const used = shot.frame?.layers.filter((source) =>
      film.scenes.some(
        (scene) =>
          id !== undefined &&
          clipSpan(scene).id === id &&
          scene.layers.some(
            (l) => l.kind === "image" && l.src === source.src && (l.originId ?? l.id) === source.id,
          ),
      ),
    ).length;

    const detail =
      status !== undefined ? (
        <span className="text-xs text-muted-foreground" title={s.checkTip}>
          {status}
        </span>
      ) : shot.frame && used !== undefined ? (
        <span className="text-xs text-muted-foreground" title={s.currentLayersTip}>
          {t.usedLayers(used, shot.frame.layers.length)}
        </span>
      ) : null;

    if (id === undefined || places.kind === "none")
      return (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground" title={s.missingTip}>
            {t.notInVideo}
          </span>
          {detail}
        </div>
      );

    if (places.kind === "pieces")
      return (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground" title={s.changedTip}>
            {s.changedInVideo} · {t.pickPart}
          </span>
          {places.pieces.map((piece) => {
            const { start, end } = piece;

            const cut = {
              production: feedback.id,
              shot: id,
              number,
              piece: { index: piece.index, count: piece.count },
              start,
              end,
            };

            return (
              <Button
                key={piece.index}
                size="xs"
                variant="outline"
                aria-label={t.jumpToPiece(number, piece.index, piece.count)}
                onClick={() => {
                  setOpen(false);
                  actions.point({ start, end, cut }, film.output);
                }}
              >
                {piece.index}/{piece.count} · {formatTime(start)}–{formatTime(end)}
              </Button>
            );
          })}
          {detail}
        </div>
      );

    const { start, end } = places;
    const cut = { production: feedback.id, shot: id, number, start, end };

    return (
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          aria-label={t.jumpToShot(number)}
          onClick={() => {
            setOpen(false);
            actions.point({ start, end, cut }, film.output);
          }}
        >
          <ScanIcon />
          {t.selectInVideo}
        </Button>
        {detail}
      </div>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          actions.compare();
          setCheck(undefined);
        }

        setOpen(next);
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <PanelsTopLeftIcon />
        {t.viewPlan}
        {version && (
          <span className="text-muted-foreground tabular-nums">
            {t.version(versions.indexOf(version) + 1)}
          </span>
        )}
      </DialogTrigger>
      {open && (
        <DialogContent
          initialFocus={heading}
          className="max-h-[88dvh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-3xl"
        >
          <DialogTitle ref={heading} tabIndex={-1}>
            {t.selectedVersion}
          </DialogTitle>
          <SelectionArea className="grid min-w-0 gap-3 overflow-y-auto pr-1 text-sm">
            {files.size > 0 && (
              <p className="text-muted-foreground">{Array.from(files).join(" · ")}</p>
            )}
            {plan && <PlanPreview value={{ kind: "board", plan }} shotAction={shotAction} />}
            {outline && (
              <details open={!plan}>
                <summary className="mb-2 text-muted-foreground hover:text-foreground">
                  {t.outline}
                </summary>
                <PlanPreview value={{ kind: "outline", outline }} />
              </details>
            )}
            {first && (
              <details open={!plan && !outline}>
                <summary className="mb-2 text-muted-foreground hover:text-foreground">
                  {t.ideas}
                </summary>
                <PlanPreview value={{ kind: "ideas", ideas: [first, ...rest] }} />
              </details>
            )}
          </SelectionArea>
          <div className="flex justify-end">
            {version && (
              <Button
                disabled={history || !!editing}
                onClick={() => {
                  setOpen(false);
                  pick({ id: version.feedbackId, index: version.index, version: version.id });
                  detach?.reveal();
                }}
              >
                {draft && draft.value.kind !== "ideas" ? t.openDraft : t.open}
              </Button>
            )}
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
