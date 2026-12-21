import { Option, Schema } from "effect";

import { CutFigures, type CutFigure } from "../../../../src/core/cutFigure.ts";
import type { Concept } from "../../lib/storyboard.ts";
import { sameFigures, type CutEntry } from "./canvas-history.ts";
import type { ShotFiguresUpdate } from "./figures/figure-contract.ts";

const validFigures = Schema.is(CutFigures);

export interface ShotFiguresDeps {
  readonly pageKey: () => string;
  /** Whether the active row's plan can take an edit right now. */
  readonly editable: () => boolean;
  /** The latest plan of the active row, read when called: the session draft, else the page plan. */
  readonly plan: () => Option.Option<Concept>;
  readonly save: (plan: Concept) => void;
  readonly record: (entry: Omit<CutEntry, "kind" | "slot">) => void;
}

export function withShotFigures(
  plan: Concept,
  shotId: string,
  figures: readonly CutFigure[],
): Option.Option<Concept> {
  const index = plan.shots.findIndex((shot) => shot.id === shotId);
  const shot = plan.shots[index];

  if (shot === undefined) return Option.none();
  const { figures: _, ...rest } = shot;

  return Option.some({
    ...plan,
    shots: plan.shots.with(index, figures.length === 0 ? rest : { ...rest, figures }),
  });
}

/** Edits of one cut's figures, always applied to the latest plan so no other edit is lost. */
export function shotFigures(deps: ShotFiguresDeps) {
  const held = new Map<string, number>();

  /** Keeps a cut from being edited, as while it moves out of the row, until the release runs. */
  function hold(shotId: string) {
    held.set(shotId, (held.get(shotId) ?? 0) + 1);
    let released = false;

    return () => {
      if (released) return;
      released = true;
      const left = (held.get(shotId) ?? 1) - 1;

      if (left > 0) held.set(shotId, left);
      else held.delete(shotId);
    };
  }

  function figures(shotId: string): Option.Option<readonly CutFigure[]> {
    if (!deps.editable() || held.has(shotId)) return Option.none();

    return deps.plan().pipe(
      Option.flatMap((plan) => Option.fromUndefinedOr(plan.shots.find((s) => s.id === shotId))),
      Option.map((shot) => shot.figures ?? []),
    );
  }

  function apply(shotId: string, next: readonly CutFigure[]): boolean {
    if (!deps.editable() || held.has(shotId) || !validFigures(next)) return false;
    const saved = Option.flatMap(deps.plan(), (plan) => withShotFigures(plan, shotId, next));

    if (Option.isNone(saved)) return false;
    deps.save(saved.value);

    return true;
  }

  const update: ShotFiguresUpdate = (shotId, change, options) => {
    const before = figures(shotId);

    if (Option.isNone(before)) return false;
    const after = change(before.value);

    if (sameFigures(before.value, after)) return true;

    if (!apply(shotId, after)) return false;

    if (options?.record !== false)
      deps.record({ pageKey: deps.pageKey(), shotId, before: before.value, after });

    return true;
  };

  return { pageKey: deps.pageKey, figures, apply, update, hold };
}
