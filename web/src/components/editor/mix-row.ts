import { Option, Schema } from "effect";
import { toast } from "sonner";

import { stackBelow } from "../../../../src/core/canvasPlace.ts";
import { fnv1a } from "../../../../src/core/fileName.ts";
import type { Planning } from "../../../../src/core/planning.ts";
import {
  canvasOf,
  rowsOf,
  type CanvasRow,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import { Shot } from "../../../../src/core/storyboard.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import { planningBook } from "../../lib/planning-lane.ts";
import type { StorySelection, StorySend, StoryState } from "../../lib/story-machine.ts";
import type { Concept } from "../../lib/storyboard.ts";
import {
  canvasBounds,
  CUT_HEIGHT,
  CUT_WIDTH,
  cutPosition,
  DUPLICATE_GAP,
  itemSize,
  rowSize,
  type Rect,
} from "./canvas-board.ts";
import { roomMoves, rowPlan } from "./canvas-data.ts";
import { rowNodeId } from "./canvas-nodes.ts";
import type { BoardPage, CreativePage } from "./creative-page.ts";
import { canonicalShot } from "./fork-recovery.ts";
import { artworkIssue, artworkMessage, type ArtworkIssue } from "./mix-artwork.ts";
import { versionPick } from "./pick-identity.ts";
import type { usePlanning } from "./planning-context.ts";
import type { PreparedFork } from "./planning-controller.tsx";
import { focusRowOnOpen } from "./story-viewport.ts";

export { artworkIssue, hasIncompatibleArtwork } from "./mix-artwork.ts";

export interface CrossRowCut {
  readonly rowId: string;
  readonly versionId: string;
  readonly shotId?: string;
  readonly number: number;
}

export function distinctRowCount(cuts: readonly CrossRowCut[]) {
  return new Set(cuts.map((cut) => cut.rowId)).size;
}

export function canCombineCrossRowCuts({
  page,
  cuts,
  items,
  ends,
}: {
  page: Pick<CreativePage, "kind">;
  cuts: readonly CrossRowCut[];
  items: readonly string[];
  ends: readonly number[];
}) {
  return page.kind === "board" && !items.length && !ends.length && distinctRowCount(cuts) >= 2;
}

function planFor(version: string, book: Planning, page: CreativePage) {
  return page.kind === "board" && page.key === version ? page.plan : rowPlan(book, version);
}

function sizedWith(canvas: PlanningCanvas, planOf: (version: string) => Concept | undefined) {
  return canvas.items.map((item) => {
    const { id, x, y } = item;

    const size =
      item.kind === "row" ? rowSize(planOf(item.version)?.shots.length ?? 0) : itemSize(item);

    return { id, x, y, ...size };
  });
}

export function sizedCanvasItems(canvas: PlanningCanvas, page: CreativePage, book = page.book) {
  return sizedWith(canvas, (version) => planFor(version, book, page));
}

function sizedCanvasItemsFromBook(canvas: PlanningCanvas, book: Planning) {
  return sizedWith(canvas, (version) => rowPlan(book, version));
}

function cutRef(row: CanvasRow, number: number, shotId?: string): CrossRowCut {
  return { rowId: row.id, versionId: row.version, number, ...(shotId !== undefined && { shotId }) };
}

interface Resolved extends CrossRowCut {
  row: CanvasRow;
  rowIndex: number;
  plan: Concept;
  shot: Shot;
}

const byRow = (a: Resolved, b: Resolved) =>
  a.row.y - b.row.y || a.row.x - b.row.x || a.rowIndex - b.rowIndex;

function orderedCuts(
  cuts: readonly CrossRowCut[],
  canvas: PlanningCanvas,
  planOf: (version: string) => Concept | undefined,
) {
  const rows = new Map(
    rowsOf(canvas).map((row, rowIndex) => [
      row.id,
      { row, rowIndex, plan: planOf(row.version), seen: new Set<number>() },
    ]),
  );

  const found: Resolved[] = [];

  for (const cut of cuts) {
    const entry = rows.get(cut.rowId);

    if (!entry?.plan || entry.row.version !== cut.versionId) continue;
    const { row, rowIndex, plan, seen } = entry;

    const index =
      cut.shotId === undefined ? cut.number - 1 : plan.shots.findIndex((s) => s.id === cut.shotId);

    const shot = plan.shots[index];

    if (!shot || seen.has(index)) continue;
    seen.add(index);
    found.push({ ...cutRef(row, index + 1, shot.id), row, rowIndex, plan, shot });
  }

  return found.toSorted((a, b) => a.number - b.number || byRow(a, b));
}

export function orderCrossRowCuts(
  cuts: readonly CrossRowCut[],
  canvas: PlanningCanvas,
  book: Planning,
  page: CreativePage,
) {
  return orderedCuts(cuts, canvas, (version) => planFor(version, book, page));
}

function rectOf(row: CanvasRow, number: number): Rect {
  const pos = cutPosition(number - 1);

  return { x: row.x + pos.x, y: row.y + pos.y, width: CUT_WIDTH, height: CUT_HEIGHT };
}

export function marqueeCrossRowCuts(
  area: Rect,
  canvas: PlanningCanvas,
  book: Planning,
  page: CreativePage,
  existing: readonly CrossRowCut[] = [],
) {
  const seen = new Set(existing.map((cut) => `${cut.rowId}:${cut.number}`));
  const cuts: CrossRowCut[] = [];

  for (const row of rowsOf(canvas)) {
    planFor(row.version, book, page)?.shots.forEach((shot, i) => {
      const box = rectOf(row, i + 1);
      const key = `${row.id}:${i + 1}`;

      if (
        !seen.has(key) &&
        box.x < area.x + area.width &&
        box.y < area.y + area.height &&
        box.x + box.width > area.x &&
        box.y + box.height > area.y
      ) {
        seen.add(key);
        cuts.push(cutRef(row, i + 1, shot.id));
      }
    });
  }

  const merged = [...existing, ...cuts];

  return distinctRowCount(merged) >= 2 ? merged : [];
}

export function crossRowBounds(
  cuts: readonly CrossRowCut[],
  canvas: PlanningCanvas,
  book: Planning,
  page: CreativePage,
): Rect {
  return canvasBounds(
    orderCrossRowCuts(cuts, canvas, book, page).map(({ row, number }) => rectOf(row, number)),
  );
}

export function crossRowSelection(
  cuts: readonly CrossRowCut[],
  canvas: PlanningCanvas,
  page: CreativePage,
): Option.Option<StorySelection> {
  const ordered = orderCrossRowCuts(cuts, canvas, page.book, page);
  const [first, ...rest] = ordered;
  const activeRow = rowsOf(canvas).find((row) => row.version === page.key);

  if (!first) return Option.none();

  if (activeRow !== undefined && ordered.every((cut) => cut.rowId === activeRow.id)) {
    const shotIds = ordered.map((cut) => cut.shotId);

    return Option.some<StorySelection>({
      target: {
        selected: [first.number, ...rest.map((cut) => cut.number)],
        ...(shotIds.every((id) => id !== undefined) && { shotIds }),
      },
      items: [],
    });
  }

  return Option.some<StorySelection>({
    target: undefined,
    items: [],
    cuts: ordered.map(({ row, number, shotId }) => cutRef(row, number, shotId)),
  });
}

function seedCuts(current: StorySelection, canvas: PlanningCanvas, page: BoardPage) {
  if (current.cuts?.length) return [...current.cuts];
  const active = rowsOf(canvas).find((row) => row.version === page.key);

  return active && current.target && !current.items.length && !current.target.figures
    ? current.target.selected.map((n, i) =>
        cutRef(active, n, current.target?.shotIds?.[i] ?? page.plan.shots[n - 1]?.id),
      )
    : [];
}

export function toggleCrossRowCut(
  current: StorySelection,
  clicked: CrossRowCut,
  canvas: PlanningCanvas,
  page: BoardPage,
): Option.Option<StorySelection> {
  const cuts = seedCuts(current, canvas, page);

  const remaining = cuts.filter(
    (cut) => cut.rowId !== clicked.rowId || cut.number !== clicked.number,
  );

  return crossRowSelection(
    remaining.length === cuts.length ? [...cuts, clicked] : remaining,
    canvas,
    page,
  );
}

export function mixControls(
  page: CreativePage,
  canvas: PlanningCanvas,
  state: StoryState,
  dispatch: StorySend,
) {
  const { cuts, selection, items } = state.context;

  return {
    toggle(row: CanvasRow, number: number) {
      if (page.kind !== "board") return;

      const pick = toggleCrossRowCut(
        { cuts, target: selection, items },
        cutRef(row, number),
        canvas,
        page,
      );

      dispatch(Option.isSome(pick) ? { type: "select", ...pick.value } : { type: "cancel" });
    },
    toggleActive(number: number) {
      if (page.kind !== "board") return false;
      const row = rowsOf(canvas).find((r) => r.version === page.key);

      if (!row || !cuts.length) return false;
      this.toggle(row, number);

      return true;
    },
    marquee(area: Rect, shift = false) {
      if (page.kind !== "board") return false;
      const existing = shift ? seedCuts({ cuts, target: selection, items }, canvas, page) : [];
      const picked = marqueeCrossRowCuts(area, canvas, page.book, page, existing);

      if (!picked.length) return false;
      dispatch({ type: "select", target: undefined, items: [], cuts: picked });

      return true;
    },
  };
}

const sameShot = Schema.toEquivalence(Shot);

/** Shot IDs a mix assigns to a repeated or missing ID follow its row and source cut. */
function duplicateShotId(rowId: string, cut: CrossRowCut, index: number) {
  const source = [rowId, cut.rowId, cut.versionId, cut.number, cut.shotId ?? "", index].join(":");

  return `mix-${fnv1a(source)}`;
}

function combine(ordered: readonly Resolved[], titleSuffix: string, rowId: string): Concept {
  const primary = ordered[0]!.plan;
  const ids = new Set<string>();

  const shots = ordered.map((cut, i) => {
    const { shot } = cut;
    const id = shot.id && !ids.has(shot.id) ? shot.id : duplicateShotId(rowId, cut, i);
    ids.add(id);

    return { ...shot, id };
  });

  return { title: `${primary.title.trim()} · ${titleSuffix}`, why: primary.why, shots };
}

const lowest = (cuts: readonly Resolved[]) =>
  cuts.reduce((last, cut) => (byRow(last, cut) < 0 ? cut : last));

function sameCut(left: Resolved, right: Resolved) {
  return (
    left.rowId === right.rowId &&
    left.versionId === right.versionId &&
    left.number === right.number &&
    left.shotId === right.shotId &&
    sameShot(left.shot, right.shot)
  );
}

type PlanningDeps = NonNullable<ReturnType<typeof usePlanning>>;

type Dependencies = Pick<PlanningDeps, "canvas" | "item" | "forkPrepared" | "sendOps"> & {
  page: BoardPage;
  cuts: readonly CrossRowCut[];
  session: EditorSession;
  titleSuffix: string;
};

export async function createMixedRowFromCuts({
  page,
  cuts,
  item,
  canvas,
  forkPrepared,
  sendOps,
  session,
  titleSuffix,
}: Dependencies) {
  const { unchanged } = session.navigation.capture();
  const ordered = orderCrossRowCuts(cuts, canvas, page.book, page);

  if (ordered.length !== cuts.length || distinctRowCount(ordered) < 2) return false;
  const initialIssue = artworkIssue(ordered);

  if (Option.isSome(initialIssue)) {
    toast.error(artworkMessage(initialIssue.value));

    return false;
  }

  const expected = ordered;
  let anchorId = lowest(ordered).row.id;
  let failure: ArtworkIssue | undefined;

  const prepared = (book: Planning, rowId: string): Option.Option<PreparedFork> => {
    failure = undefined;
    const freshCanvas = canvasOf(book);

    if (rowsOf(freshCanvas).some((row) => rowPlan(book, row.version) === undefined))
      return Option.none();
    const resolved = orderedCuts(expected, freshCanvas, (version) => rowPlan(book, version));

    if (resolved.length !== expected.length || distinctRowCount(resolved) < 2) return Option.none();
    const issue = artworkIssue(resolved);

    if (Option.isSome(issue)) {
      failure = issue.value;

      return Option.none();
    }

    if (resolved.some((cut, i) => expected[i] === undefined || !sameCut(expected[i]!, cut)))
      return Option.none();

    const anchor = lowest(resolved);
    const plan = combine(resolved, titleSuffix, rowId);
    const combinedSize = rowSize(plan.shots.length);

    const anchorBox = {
      id: anchor.row.id,
      x: anchor.row.x,
      y: anchor.row.y,
      ...rowSize(anchor.plan.shots.length),
    };

    const { places } = stackBelow(sizedCanvasItemsFromBook(freshCanvas, book), anchorBox, [
      combinedSize,
    ]);

    const place = places[0];

    if (place === undefined) return Option.none();
    anchorId = anchor.row.id;

    return Option.some({ base: anchor.row.version, plan, place: { id: rowId, ...place } });
  };

  const retryKey = `mix:${JSON.stringify(
    expected.map(({ rowId, versionId, shotId, number, shot }) => [
      rowId,
      versionId,
      shotId ?? number,
      number,
      canonicalShot(shot),
    ]),
  )}`;

  const placed = await forkPrepared(retryKey, prepared);

  if (!placed) {
    if (failure !== undefined) toast.error(artworkMessage(failure));

    return false;
  }

  const book = planningBook(item);
  const latest = canvasOf(book);
  const row = rowsOf(latest).find((r) => r.id === placed.id);
  const version = book.versions.find((v) => v.id === row?.version);

  if (version?.value.kind !== "board") return false;

  const landed = version.value.plan.shots;

  const combinedSize = rowSize(landed.length);

  const neighbors = sizedCanvasItemsFromBook(latest, book).filter(
    (entry) => entry.id !== placed.id,
  );

  const { moves } = stackBelow(
    neighbors,
    {
      id: placed.id,
      x: placed.x,
      y: placed.y - combinedSize.height - DUPLICATE_GAP,
      ...combinedSize,
    },
    [combinedSize],
  );

  if (moves.length) void sendOps(roomMoves(latest, moves), latest, { record: false });

  if (!unchanged()) return true;
  const shotIds = landed.map((shot) => shot.id);
  focusRowOnOpen(item.id, rowNodeId(placed.id), rowNodeId(anchorId));
  session.set("storyJump", {
    version: version.id,
    target: {
      selected: [1, ...landed.slice(1).map((_, i) => i + 2)],
      ...(shotIds.every((id) => id !== undefined) && { shotIds }),
    },
    preserveFraming: true,
  });
  session.follow(versionPick(version));

  return true;
}
