import { Struct } from "effect";

import type { CanvasFigure } from "../../../../../src/core/canvasFigure.ts";
import type { CutFigure } from "../../../../../src/core/cutFigure.ts";
import type { BindLookup, FigureGeom, FrameSpace } from "../../../../../src/core/figureModel.ts";
import { messages } from "../../../i18n/index.ts";
import { canvasPutOps, canvasRemoveOps, cutFiguresAfter } from "./figure-commit.ts";
import type { FigureGestureContext, FigureSpaceKey } from "./figure-contract.ts";
import { figureEngine } from "./figure-engine.ts";
import { canvasGeom, cutGeom } from "./figure-resolve.ts";
import { figureTools } from "./figure-tools.ts";
import { selectWhenSaved, writeCanvas, writeCut } from "./figure-write.ts";

export interface TextTarget {
  readonly space: FigureSpaceKey;
  readonly geom: FigureGeom;
  /** A text the Text tool just placed, not written yet. */
  readonly draft: boolean;
  readonly lookup: BindLookup;
  readonly frame: FrameSpace | undefined;
}

/** The text and revision when editing began; an edit is refused if the figure changed since. */
export interface TextOrigin {
  readonly text: string;
  readonly rev: number | undefined;
}

export function withText(geom: FigureGeom, text: string): FigureGeom | undefined {
  if (geom.kind === "line") return geom;

  if (geom.kind === "text") return text.trim() === "" ? undefined : { ...geom, text };

  if (text.trim() !== "") return { ...geom, text };

  return geom.kind === "arrow" ? Struct.omit(geom, ["text"]) : Struct.omit(geom, ["text"]);
}

const textOf = (figure: FigureGeom | CutFigure) =>
  figure.kind === "line" ? "" : (figure.text ?? "");

export function textOrigin(target: TextTarget): TextOrigin {
  const text = textOf(target.geom);

  if (target.draft || target.space.kind !== "canvas") return { text, rev: undefined };
  const stored = figureEngine.context()?.canvasFigures.find((item) => item.id === target.geom.id);

  return { text, rev: stored === undefined ? undefined : (stored.rev ?? 0) };
}

function commitCanvas(
  ctx: FigureGestureContext,
  target: TextTarget,
  origin: TextOrigin,
  next: FigureGeom | undefined,
): void {
  const { geom, lookup, space } = target;

  if (target.draft) {
    if (next === undefined) return;

    const saved = writeCanvas(ctx, canvasPutOps([next], new Map(), lookup));

    if (!figureTools.get().locked) selectWhenSaved(saved, [next.id], "replace", space);

    return;
  }

  if (origin.rev === undefined) return;
  const current = ctx.canvasFigures.find((item) => item.id === geom.id);

  if (current === undefined) {
    ctx.notify(messages().canvasFigures.textChanged);

    return;
  }

  const stored = new Map<string, CanvasFigure>(ctx.canvasFigures.map((item) => [item.id, item]));
  stored.set(geom.id, { ...current, rev: origin.rev });

  if (next !== undefined) {
    void writeCanvas(ctx, canvasPutOps([next], stored, lookup));

    return;
  }

  const ops = canvasRemoveOps([geom.id], stored, ctx.canvasFigures.map(canvasGeom), lookup);
  void writeCanvas(ctx, ops);
}

function commitCut(
  ctx: FigureGestureContext,
  target: TextTarget,
  origin: TextOrigin,
  text: string,
  shotId: string,
): void {
  const { geom, lookup, frame, draft, space } = target;

  if (frame === undefined) return;
  const created = draft ? withText(geom, text) : undefined;

  if (draft && created === undefined) return;
  let stale = false;

  const saved = writeCut(ctx, shotId, (figures) => {
    if (created !== undefined) {
      const change = {
        figures: [created],
        existing: new Set<string>(),
        removed: new Set<string>(),
      };

      return cutFiguresAfter({ ...change, frame, lookup })(figures);
    }

    const current = figures.find((figure) => figure.id === geom.id);

    if (current === undefined || textOf(current) !== origin.text) {
      stale = true;

      return undefined;
    }

    const next = withText(cutGeom(current, frame), text);
    const ids = new Set([geom.id]);

    return cutFiguresAfter({
      figures: next === undefined ? [] : [next],
      existing: ids,
      removed: next === undefined ? ids : new Set(),
      frame,
      lookup,
    })(figures);
  });

  if (stale) ctx.notify(messages().canvasFigures.textChanged);

  if (created !== undefined && !figureTools.get().locked)
    selectWhenSaved(Promise.resolve(saved), [created.id], "replace", space);
}

/**
 * Ends editing. A new text is written only when it has text; an edited one only when it changed,
 * and only if nobody changed it meanwhile. An empty standalone text is removed. Trailing blank
 * lines, such as the one Enter adds after an IME composition, are dropped.
 */
export function commitText(target: TextTarget, typed: string, origin: TextOrigin): void {
  const { space, geom, draft } = target;
  const ctx = figureEngine.context();
  const text = typed.trimEnd();

  if (figureTools.get().editing?.id === geom.id) figureTools.set({ editing: undefined });

  if (figureEngine.draft()?.geom.id === geom.id) figureEngine.setDraft(undefined);

  if (ctx === undefined) return;
  const next = withText(geom, text);

  if (!draft && next !== undefined && (typed === origin.text || text === origin.text)) return;

  if (space.kind === "cut") commitCut(ctx, target, origin, text, space.shotId);
  else commitCanvas(ctx, target, origin, next);
}
