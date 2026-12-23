import { Option, Schema } from "effect";

import type { Planning } from "../../../../src/core/planning.ts";
import { canvasOf, rowsOf, type CanvasRow } from "../../../../src/core/planningCanvas.ts";
import { Concept, Shot } from "../../../../src/core/storyboard.ts";
import type { RowPlace } from "./canvas-board.ts";
import { rowPlaceIn, rowPlan } from "./canvas-data.ts";

export interface PreparedFork {
  readonly base: string;
  readonly plan: Concept;
  readonly place: RowPlace;
}

const sameShot = Schema.toEquivalence(Shot);

const shotBody = (shot: Shot) => ({ ...shot, id: "id" });

function samePlan(expected: Concept, actual: Concept) {
  return (
    expected.title === actual.title &&
    expected.why === actual.why &&
    expected.shots.length === actual.shots.length &&
    expected.shots.every((shot, i) => {
      const other = actual.shots[i];

      return (
        other !== undefined &&
        (shot.id === undefined || other.id === shot.id) &&
        sameShot(shotBody(shot), shotBody(other))
      );
    })
  );
}

export const FORK_REJECTION = { invalid: {}, changed: {} };

const encodeShot = Schema.encodeSync(Shot);

const encodePlan = Schema.encodeSync(Concept);

export const canonicalShot = (shot: Shot) => JSON.stringify(encodeShot(shot));

export const canonicalPlan = (plan: Concept) => JSON.stringify(encodePlan(plan));

/** A duplicate row's retry key follows canonical source plan content. */
export function forkRowRetryKey(row: Pick<CanvasRow, "id" | "version">) {
  return (book: Planning) => {
    const source = rowPlan(book, row.version);

    return source === undefined
      ? undefined
      : `dup:${row.id}:${row.version}:${canonicalPlan(source)}`;
  };
}

export function forkRowPrepared(row: Pick<CanvasRow, "version">, place: RowPlace) {
  let initial: Concept | undefined;

  return (book: Planning, rowId: string): Option.Option<PreparedFork> => {
    const plan = rowPlan(book, row.version);

    if (plan === undefined) return Option.none();

    if (initial === undefined) initial = plan;
    else if (!samePlan(initial, plan)) throw FORK_REJECTION.changed;

    return Option.some({ base: row.version, plan, place: { ...place, id: rowId } });
  };
}

/** The landed row of this fork, only when its version has the prepared parent and plan. */
export function matchedForkRow(
  planning: Planning,
  rowId: string,
  expectedBase: string,
  expectedPlan: Concept,
): Option.Option<RowPlace> {
  const located = rowPlaceIn(planning, rowId);
  const row = rowsOf(canvasOf(planning)).find((entry) => entry.id === rowId);
  const version = planning.versions.find((entry) => entry.id === row?.version);

  if (
    located === undefined ||
    version === undefined ||
    version.parent !== expectedBase ||
    version.value.kind !== "board" ||
    !samePlan(expectedPlan, version.value.plan)
  )
    return Option.none();

  return Option.some(located);
}
