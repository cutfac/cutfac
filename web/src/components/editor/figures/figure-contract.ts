import type { MouseEvent, PointerEvent } from "react";

import type { CanvasFigure } from "../../../../../src/core/canvasFigure.ts";
import type { CutFigure } from "../../../../../src/core/cutFigure.ts";
import type { BindBox, FrameSpace, Point } from "../../../../../src/core/figureModel.ts";
import type { CanvasItem, CanvasOp } from "../../../../../src/core/planningCanvas.ts";

export type FigureSpaceKey =
  | { readonly kind: "canvas" }
  | { readonly kind: "cut"; readonly shotId: string };

export type SelectMode = "replace" | "toggle" | "add";

/** Atomic, acknowledged write of one gesture; resolves false when refused (nothing applied). record=false skips undo history. */
export type CanvasCommit = (
  ops: readonly CanvasOp[],
  options?: { readonly record?: boolean },
) => Promise<boolean>;

/** Update one cut's shapes on the active row's latest plan; false when the plan is locked or the cut is gone. */
export type ShotFiguresUpdate = (
  shotId: string,
  update: (figures: readonly CutFigure[]) => readonly CutFigure[],
  options?: { readonly record?: boolean },
) => boolean;

export interface CanvasHistory {
  readonly undo: () => void;
  readonly redo: () => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export interface CutSpaceRef {
  readonly shotId: string;
  readonly number: number;
  readonly element: HTMLElement;
  readonly frame: FrameSpace;
  readonly figures: readonly CutFigure[];
}

export type CutSpaceHit =
  | { readonly kind: "editable"; readonly ref: CutSpaceRef }
  | { readonly kind: "locked"; readonly reason: string }
  | { readonly kind: "outside" };

export interface FigureGestureContext {
  readonly canvasFigures: readonly CanvasFigure[];
  readonly canvasItems: readonly CanvasItem[];
  readonly targets: readonly BindBox[];
  readonly selected: readonly string[];
  readonly cutSelected: { readonly shotId: string; readonly ids: readonly string[] } | undefined;
  readonly layoutLocked: boolean;
  readonly cutAt: (client: Point) => CutSpaceHit;
  readonly commitCanvas: CanvasCommit;
  readonly updateShot: ShotFiguresUpdate;
  readonly select: (ids: readonly string[], mode: SelectMode, space: FigureSpaceKey) => void;
  readonly notify: (message: string) => void;
}

export interface FigureGestures {
  /** Called first in the pane's pointerdown capture. true = the engine owns this pointer until up/cancel. */
  readonly claim: (event: PointerEvent<HTMLElement>) => boolean;
  readonly move: (event: PointerEvent<HTMLElement>) => void;
  readonly up: (event: PointerEvent<HTMLElement>) => void;
  readonly cancel: () => void;
  /** true = handled (edit a shape's text, or create text on empty canvas). */
  readonly doubleClick: (event: MouseEvent<HTMLElement>) => boolean;
}
