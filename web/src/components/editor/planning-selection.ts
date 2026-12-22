import { Option, Schema } from "effect";
import { toast } from "sonner";

import { resolvedFigure } from "../../../../src/core/canvasFigureEdit.ts";
import { canvasLookup } from "../../../../src/core/canvasLayout.ts";
import { DraftValue, PlanVersion, type Planning } from "../../../../src/core/planning.ts";
import { canvasOf, type PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import { Concept, Shot } from "../../../../src/core/storyboard.ts";
import type { EditInput, ItemDetail } from "../../api.ts";
import { messages } from "../../i18n/index.ts";
import { STALE_WRITE_TOAST } from "../../lib/notify.ts";
import { bookOf } from "../../lib/planning-lane.ts";
import { followShots } from "../../lib/storyboard.ts";
import { rowPlan } from "./canvas-data.ts";
import { sameContent } from "./canvas-history.ts";

export function selectionChanged() {
  toast.error(messages().creative.selectionChanged, STALE_WRITE_TOAST);
}

const sameShot = Schema.toEquivalence(Shot);

export const samePlan = Schema.toEquivalence(Concept);

export function sameSelectedShots(
  before: Concept,
  selected: readonly number[],
  after: Concept,
  matched: readonly number[],
) {
  const shots = matched.map((n) => after.shots[n - 1]);

  return (
    selected.length === matched.length &&
    selected.every((n) => {
      const old = before.shots[n - 1];

      return old && shots.some((shot) => shot && sameShot(old, shot));
    })
  );
}

export interface ShownBoard {
  readonly key: string;
  readonly plan: Concept;
  readonly book: Planning;
}

/** The book as the page showed it: the row it is on shows the plan on screen, saved or not. */
function shownBook({ key, plan, book }: ShownBoard): Planning {
  return {
    ...book,
    drafts: [
      ...book.drafts.filter((entry) => entry.base !== key),
      { base: key, token: "shown", value: { kind: "board", plan } },
    ],
  };
}

/** The named arrows as `book` draws them: a bound end keeps its point only as a fallback. */
function asDrawn(named: ReadonlySet<string>, canvas: PlanningCanvas, book: Planning) {
  const lookup = canvasLookup(canvas.items, book);

  return {
    ...canvas,
    items: canvas.items.map((item) =>
      item.kind === "arrow" && named.has(item.id)
        ? { ...item, ...resolvedFigure(item, lookup) }
        : item,
    ),
  };
}

type DrawnItem = PlanningCanvas["items"][number];

type DrawnArrow = Extract<DrawnItem, { readonly kind: "arrow" }>;

const atOrigin = { x: 0, y: 0 };

const corners = (arrow: DrawnArrow) => [
  arrow.x,
  arrow.y,
  arrow.start.x,
  arrow.start.y,
  arrow.end.x,
  arrow.end.y,
];

const withoutCorners = (arrow: DrawnArrow): DrawnArrow => ({
  ...arrow,
  ...atOrigin,
  start: { ...arrow.start, ...atOrigin },
  end: { ...arrow.end, ...atOrigin },
});

/** Storing an arrow puts its ends relative to its corner, which can shift them by a hair. */
function sameDrawn(before: DrawnItem, after: DrawnItem) {
  if (before.kind !== "arrow" || after.kind !== "arrow") return sameContent(before, after);
  const theirs = corners(after);

  return (
    sameContent(withoutCorners(before), withoutCorners(after)) &&
    corners(before).every((value, index) => Math.abs(value - theirs[index]!) < 1e-9)
  );
}

/**
 * Whether the canvas a request names is still the one the page showed: the same items, drawn the
 * same way, over the same plan in every row it names. `superseded` says the page's own save wrote
 * the row it is on, which is not a change someone else made.
 */
export function sameShownBoard(
  shown: ShownBoard,
  ids: Iterable<string>,
  seen: PlanningCanvas,
  book: Planning,
  superseded: boolean,
): boolean {
  const named = new Set(ids);
  const canvas = canvasOf(book);
  const was = new Map(asDrawn(named, seen, shownBook(shown)).items.map((item) => [item.id, item]));
  const now = new Map(asDrawn(named, canvas, book).items.map((item) => [item.id, item]));

  for (const id of named) {
    const before = was.get(id);
    const after = now.get(id);

    if (before && after ? !sameDrawn(before, after) : before !== after) return false;
  }

  for (const item of canvas.items) {
    if (item.kind !== "row" || !named.has(item.id)) continue;
    const own = item.version === shown.key;

    if (own && superseded) continue;
    const before = own ? shown.plan : rowPlan(shown.book, item.version);
    const after = rowPlan(book, item.version);

    if (before && after ? !samePlan(before, after) : before !== after) return false;
  }

  return true;
}

const sameValue = Schema.toEquivalence(DraftValue);

const sameVersion = Schema.toEquivalence(PlanVersion);

function sameRow(before: Planning, after: Planning, key: string) {
  const a = rowPlan(before, key);
  const b = rowPlan(after, key);

  return a && b && samePlan(a, b);
}

function sameBase(before: Planning, after: Planning, key: string) {
  const a = before.versions.find((entry) => entry.id === key);
  const b = after.versions.find((entry) => entry.id === key);

  if (!a || !b || !sameVersion(a, b)) return false;
  const old = before.drafts.find((draft) => draft.base === key);
  const fresh = after.drafts.find((draft) => draft.base === key);

  return old && fresh ? sameValue(old.value, fresh.value) : old === fresh;
}

/** A retry may follow the same shots to new positions, but must never shrink the selection. */
export function planningSelection(
  input: EditInput,
  seen: ItemDetail,
  fresh: ItemDetail,
): EditInput | undefined {
  if (seen.revisions.planning === fresh.revisions.planning) return input;
  const before = bookOf(seen);
  const after = bookOf(fresh);
  const { canvas, creative, storyboard } = input;

  if (canvas || creative?.row) {
    const from = canvasOf(before).items;
    const to = canvasOf(after).items;
    const whole = canvas?.selected.length === 0;

    if (whole && from.length !== to.length) return;
    const ids = new Set(whole ? from.map((entry) => entry.id) : canvas?.selected);

    if (creative?.row) ids.add(creative.row);

    for (const id of ids) {
      const a = from.find((entry) => entry.id === id);
      const b = to.find((entry) => entry.id === id);

      if (!a || !b || !sameContent(a, b)) return;

      if (a.kind === "row" && !sameRow(before, after, a.version)) return;
    }
  }

  if (creative?.base && !sameBase(before, after, creative.base)) return;

  if (!storyboard?.base) return input;
  const plan = rowPlan(after, storyboard.base);

  if (!plan) return;
  const selected = followShots(plan.shots, storyboard);

  if (Option.isNone(selected)) return;

  if (!sameSelectedShots(storyboard.plan, storyboard.selected, plan, selected.value.selected))
    return;

  return { ...input, storyboard: { ...storyboard, ...selected.value, plan } };
}
