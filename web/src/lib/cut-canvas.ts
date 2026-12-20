import { Option } from "effect";

import { shotsOf, type ShotRef } from "../../../src/core/shotRef.ts";
import type { ItemDetail } from "../api.ts";
import type { StoryPick, StoryTarget } from "./storyboard.ts";
import { cutRef, type Target } from "./target.ts";

export interface CutCanvasTarget {
  readonly pick: { readonly id: string; readonly index: number; readonly version: string };
  readonly selected: number[];
  readonly shotIds: string[];
}

export interface CutCanvasOpen {
  readonly pick: StoryPick;
  readonly jump: { readonly version: string; readonly target: StoryTarget };
}

/** The plan version that made a film, with the cut's shots selected where that plan still has them. */
export function cutOnCanvas(item: ItemDetail, cut: ShotRef): Option.Option<CutCanvasTarget> {
  const production = item.doc.feedback.find((entry) => entry.id === cut.production);
  const base = production?.creative?.kind === "produce" ? production.creative.base : undefined;

  const version =
    base === undefined ? undefined : item.planning?.versions.find((entry) => entry.id === base);

  const value = version?.value;

  if (version === undefined || value === undefined || value.kind !== "board") return Option.none();

  const shots = value.plan.shots;

  const matched = shotsOf(cut).flatMap(({ shot }) => {
    const position = shots.findIndex((entry) => entry.id === shot);

    return position === -1 ? [] : [{ position: position + 1, shot }];
  });

  if (matched.length === 0) return Option.none();

  const ordered = matched.toSorted((a, b) => a.position - b.position);

  return Option.some({
    pick: { id: version.feedbackId, index: version.index, version: version.id },
    selected: ordered.map((entry) => entry.position),
    shotIds: ordered.map((entry) => entry.shot),
  });
}

/** What opens a cut on the canvas: pick the plan version that made the film, then select the cut's shots there. */
export function cutCanvasOpen(item: ItemDetail, cut: ShotRef): Option.Option<CutCanvasOpen> {
  return Option.flatMap(cutOnCanvas(item, cut), ({ pick, selected, shotIds }) => {
    const [first, ...rest] = selected;

    if (first === undefined) return Option.none();

    return Option.some({
      pick: { id: pick.id, index: pick.index, version: pick.version },
      jump: { version: pick.version, target: { selected: [first, ...rest], shotIds } },
    });
  });
}

export interface CutCanvasLocks {
  readonly blocked: boolean;
  readonly history: boolean;
  readonly caption: boolean;
  readonly merging: boolean;
}

/** The selected cut's canvas open action, unless an edit, preview, history, caption or merge locks the editor. */
export function selectedCutCanvasOpen(
  item: ItemDetail,
  target: Target,
  locks: CutCanvasLocks,
): Option.Option<CutCanvasOpen> {
  if (locks.blocked || locks.history || locks.caption || locks.merging) return Option.none();

  return Option.flatMap(cutRef(target), (cut) => cutCanvasOpen(item, cut));
}
