import { useSyncExternalStore } from "react";

import type { BindBox, FigureGeom, Guide } from "../../../../../src/core/figureModel.ts";
import type { FigureGestureContext, FigureSpaceKey } from "./figure-contract.ts";

/** Figures drawn over the stored ones in one space: a gesture's preview, or a write in flight. */
export interface Overlay {
  readonly space: FigureSpaceKey;
  readonly figures: readonly FigureGeom[];
  readonly removed: readonly string[];
  readonly guides: readonly Guide[];
  readonly highlight: BindBox | undefined;
  /** Figure ids shown as selected while the overlay lasts, such as Alt-drag copies. */
  readonly selection: readonly string[] | undefined;
  readonly moving: boolean;
}

export interface SpaceView {
  readonly live: Overlay | undefined;
  readonly pending: readonly Overlay[];
  readonly draft: FigureGeom | undefined;
}

interface EngineState {
  readonly live: Overlay | undefined;
  readonly pending: readonly Overlay[];
  readonly draft: { readonly space: FigureSpaceKey; readonly geom: FigureGeom } | undefined;
}

export const spaceKey = (space: FigureSpaceKey): string =>
  space.kind === "canvas" ? "canvas" : `cut:${space.shotId}`;

export const sameSpace = (a: FigureSpaceKey, b: FigureSpaceKey): boolean =>
  spaceKey(a) === spaceKey(b);

const EMPTY: SpaceView = { live: undefined, pending: [], draft: undefined };

const IDLE: EngineState = { live: undefined, pending: [], draft: undefined };

let state = IDLE;

let views = new Map<string, SpaceView>();

let context: FigureGestureContext | undefined;

/** Bumped when a board mounts or unmounts, so callbacks from an earlier board do nothing. */
let generation = 0;

/** Bumped on every gesture, so a late acknowledgement doesn't replace a newer choice. */
let gestures = 0;

const listeners = new Set<() => void>();

function viewsOf(next: EngineState): Map<string, SpaceView> {
  const keys = new Set<string>();

  if (next.live !== undefined) keys.add(spaceKey(next.live.space));

  if (next.draft !== undefined) keys.add(spaceKey(next.draft.space));

  for (const entry of next.pending) keys.add(spaceKey(entry.space));

  const result = new Map<string, SpaceView>();

  for (const key of keys) {
    const live =
      next.live !== undefined && spaceKey(next.live.space) === key ? next.live : undefined;

    const draft =
      next.draft !== undefined && spaceKey(next.draft.space) === key ? next.draft.geom : undefined;

    const pending = next.pending.filter((entry) => spaceKey(entry.space) === key);
    const before = views.get(key);

    const unchanged =
      before !== undefined &&
      before.live === live &&
      before.draft === draft &&
      before.pending.length === pending.length &&
      before.pending.every((entry, index) => entry === pending[index]);

    result.set(key, unchanged ? before : { live, pending, draft });
  }

  return result;
}

function update(patch: Partial<EngineState>) {
  state = { ...state, ...patch };
  views = viewsOf(state);

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export const figureEngine = {
  view: (space: FigureSpaceKey): SpaceView => views.get(spaceKey(space)) ?? EMPTY,
  live: () => state.live,
  draft: () => state.draft,
  setLive(live: Overlay | undefined) {
    if (state.live !== live) update({ live });
  },
  /** Keeps a committed change on screen until the write settles; returns the release. */
  hold(held: Overlay): () => void {
    const owner = generation;
    update({ pending: [...state.pending, held] });

    return () => {
      if (owner === generation && state.pending.includes(held))
        update({ pending: state.pending.filter((entry) => entry !== held) });
    };
  },
  setDraft(draft: EngineState["draft"]) {
    if (state.draft !== draft) update({ draft });
  },
  context: () => context,
  setContext(next: FigureGestureContext | undefined) {
    context = next;
  },
  /** Forgets every preview, held write and draft, and invalidates callbacks still in flight. */
  reset() {
    generation += 1;
    context = undefined;
    update(IDLE);
  },
  generation: () => generation,
  beginGesture() {
    gestures += 1;
  },
  subscribe,
};

/** A check that stays true only while the same board and gesture are current. */
export function stillCurrent(): () => boolean {
  const owner = generation;
  const gesture = gestures;

  return () => owner === generation && gesture === gestures;
}

export function useSpaceView(space: FigureSpaceKey): SpaceView {
  const key = spaceKey(space);

  return useSyncExternalStore(subscribe, () => views.get(key) ?? EMPTY);
}

export function overlay(space: FigureSpaceKey, patch: Partial<Omit<Overlay, "space">>): Overlay {
  return {
    space,
    figures: [],
    removed: [],
    guides: [],
    highlight: undefined,
    selection: undefined,
    moving: false,
    ...patch,
  };
}
