import { Struct } from "effect";
import { useSyncExternalStore } from "react";

import { DEFAULT_FIGURE_STYLE, type FigureStyle } from "../../../../../src/core/figureModel.ts";
import type { FigureSpaceKey } from "./figure-contract.ts";
import type { InkSpace } from "./figure-palette.ts";

export type DrawTool = "rect" | "ellipse" | "arrow" | "line" | "text";

export const DEFAULT_CUT_FIGURE_STYLE: FigureStyle = {
  ...DEFAULT_FIGURE_STYLE,
  size: "s",
};

export interface FigureEditing {
  readonly space: FigureSpaceKey;
  readonly id: string;
}

export interface FigureToolsState {
  readonly tool: DrawTool | undefined;
  readonly locked: boolean;
  readonly style: FigureStyle;
  readonly cutStyle: FigureStyle;
  readonly snapping: boolean;
  readonly editing: FigureEditing | undefined;
  readonly gesture: boolean;
  readonly drag:
    | { readonly ids: readonly string[]; readonly dx: number; readonly dy: number }
    | undefined;
}

const idle = { tool: undefined, editing: undefined, gesture: false, drag: undefined };

let state: FigureToolsState = {
  ...idle,
  locked: false,
  style: DEFAULT_FIGURE_STYLE,
  cutStyle: DEFAULT_CUT_FIGURE_STYLE,
  snapping: false,
};

const listeners = new Set<() => void>();

function set(patch: Partial<FigureToolsState>): void {
  if (Struct.keys(patch).every((key) => state[key] === patch[key])) return;
  state = { ...state, ...patch };

  for (const listener of listeners) listener();
}

export const figureTools = {
  get: () => state,
  set,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  },
  reset: () => set(idle),
};

export function styleForSpace(
  tools: Pick<FigureToolsState, "style" | "cutStyle">,
  space: InkSpace,
): FigureStyle {
  return space === "cut" ? tools.cutStyle : tools.style;
}

export function setSpaceStyle(space: InkSpace, patch: Partial<FigureStyle>): void {
  if (space === "cut") set({ cutStyle: { ...state.cutStyle, ...patch } });
  else set({ style: { ...state.style, ...patch } });
}

export function useFigureTools(): FigureToolsState {
  return useSyncExternalStore(figureTools.subscribe, figureTools.get);
}
