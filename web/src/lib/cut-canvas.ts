import { Option } from "effect";

import { shotsOf, type ShotRef } from "../../../src/core/shotRef.ts";
import type { ItemDetail } from "../api.ts";

export interface CutCanvasTarget {
  readonly pick: { readonly id: string; readonly index: number; readonly version: string };
  readonly selected: number[];
  readonly shotIds: string[];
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
