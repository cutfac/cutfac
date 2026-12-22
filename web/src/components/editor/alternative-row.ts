import {
  canvasOf,
  rowsOf,
  type CanvasRow,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import { planningBook } from "../../lib/planning-lane.ts";
import type { Concept, StoryTarget } from "../../lib/storyboard.ts";
import {
  DUPLICATE_GAP,
  duplicatePlace,
  itemSize,
  rowSize,
  temporaryRowPlace,
} from "./canvas-board.ts";
import { roomMoves, rowPlan } from "./canvas-data.ts";
import { rowNodeId } from "./canvas-nodes.ts";
import type { BoardPage, CreativePage } from "./creative-page.ts";
import { versionPick } from "./pick-identity.ts";
import type { usePlanning } from "./planning-context.ts";
import { focusRowOnOpen } from "./story-viewport.ts";

export function canTryAlternativeRow({
  page,
  selection,
  items,
  ends,
}: {
  page: Pick<CreativePage, "kind" | "version">;
  selection: StoryTarget | undefined;
  items: readonly string[];
  ends: readonly number[];
}) {
  return (
    page.kind === "board" &&
    page.version !== undefined &&
    selection !== undefined &&
    selection.selected.length > 0 &&
    !items.length &&
    selection.figures === undefined &&
    !ends.length
  );
}

export function mapSelectedCutsToFork(
  sourcePlan: Concept,
  selection: StoryTarget,
  forkedPlan: Concept,
): StoryTarget | undefined {
  const positions = new Map<string, number>();
  forkedPlan.shots.forEach(({ id }, i) => {
    if (id !== undefined) positions.set(id, i + 1);
  });
  const mapped = new Set<number>();
  selection.selected.forEach((n, i) => {
    const match =
      positions.get(selection.shotIds?.[i] ?? "") ??
      positions.get(sourcePlan.shots[n - 1]?.id ?? "") ??
      n;

    if (forkedPlan.shots[match - 1]) mapped.add(match);
  });
  const [first, ...rest] = [...mapped].toSorted((a, b) => a - b);

  if (first === undefined) return;

  const selected: StoryTarget["selected"] = [first, ...rest];
  const shotIds = selected.map((n) => forkedPlan.shots[n - 1]?.id);

  return {
    selected,
    ...(shotIds.every((id) => id !== undefined) && { shotIds }),
    ...(selection.styleFrames && { styleFrames: true }),
  };
}

type Source = Pick<BoardPage, "key" | "version" | "book" | "plan">;

function sizedCanvasItems(canvas: PlanningCanvas, page: Source) {
  return canvas.items.map((item) => {
    const { id, x, y } = item;

    if (item.kind !== "row") return { id, x, y, ...itemSize(item) };
    const plan = item.version === page.key ? page.plan : rowPlan(page.book, item.version);

    return { id, x, y, ...rowSize(plan?.shots.length ?? 0) };
  });
}

type Dependencies = Pick<
  NonNullable<ReturnType<typeof usePlanning>>,
  "canvas" | "item" | "forkRow" | "sendOps"
> & {
  page: Source;
  selection: StoryTarget;
  session: EditorSession;
};

export async function createAlternativeRowFromCuts({
  page,
  selection,
  item,
  canvas,
  forkRow,
  sendOps,
  session,
}: Dependencies) {
  if (!page.version) return false;
  const { unchanged } = session.navigation.capture();
  const existing = rowsOf(canvas).find((row) => row.version === page.key);

  const source: CanvasRow = existing ?? {
    id: page.key,
    kind: "row",
    version: page.version.id,
    ...temporaryRowPlace(canvas.items),
  };

  const size = rowSize(page.plan.shots.length);
  const sourceBox = { id: source.id, x: source.x, y: source.y, ...size };
  const { place } = duplicatePlace(sizedCanvasItems(canvas, page), sourceBox);
  const placed = await forkRow(source, { id: crypto.randomUUID(), ...place });

  if (!placed) return false;

  const book = planningBook(item);
  const latest = canvasOf(book);
  const row = rowsOf(latest).find((entry) => entry.id === placed.id);
  const version = book.versions.find((entry) => entry.id === row?.version);

  if (version?.value.kind !== "board") return false;

  if (!canvas.items.some((entry) => entry.id === placed.id)) {
    const items = sizedCanvasItems(latest, { ...page, book });

    const { moves } = duplicatePlace(
      items.filter((entry) => entry.id !== placed.id),
      {
        ...sourceBox,
        x: placed.x,
        y: placed.y - size.height - DUPLICATE_GAP,
      },
    );

    if (moves.length) void sendOps(roomMoves(latest, moves), latest, { record: false });
  }

  if (!unchanged()) return true;

  const target = mapSelectedCutsToFork(page.plan, selection, version.value.plan) ?? {
    selected: selection.selected,
  };

  focusRowOnOpen(item.id, rowNodeId(placed.id), existing && rowNodeId(existing.id));
  session.set("storyJump", { version: version.id, target, preserveFraming: true });
  session.follow(versionPick(version));

  return true;
}
