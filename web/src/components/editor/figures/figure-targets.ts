import { Option, Schema } from "effect";

import {
  BindTarget,
  isFigure,
  type CanvasFigure,
  type Terminal,
} from "../../../../../src/core/canvasFigure.ts";
import { geomToCanvasFigure } from "../../../../../src/core/figureAdapt.ts";
import { figureBounds, freezeBindings } from "../../../../../src/core/figureGeometry.ts";
import {
  targetKey,
  type BindBox,
  type FigureGeom,
  type GeomTarget,
} from "../../../../../src/core/figureModel.ts";
import type { CanvasOp, PlanningCanvas } from "../../../../../src/core/planningCanvas.ts";
import { MIN_BOX } from "../../../lib/box.ts";
import type { StorySelection } from "../../../lib/story-machine.ts";
import { followShots, type Concept, type Shot, type StoryTarget } from "../../../lib/storyboard.ts";
import { clampUnit } from "../../../lib/target.ts";
import { CUT_HEIGHT, CUT_WIDTH, cutPosition, itemSize, type CanvasBox } from "../canvas-board.ts";
import type { CanvasFlowNode } from "../canvas-nodes.ts";
import type { FigureSpaceKey, SelectMode } from "./figure-contract.ts";
import { translateFigure } from "./figure-move.ts";
import {
  canvasGeom,
  cutFrame as frameSpace,
  cutGeom,
  figureBoxes as bindBoxes,
  lookupOf,
} from "./figure-resolve.ts";
import { figureMeasure } from "./figure-text.ts";

/** Node positions already include both React Flow grip drags and mixed-selection previews. */
export function canvasTargets(nodes: readonly CanvasFlowNode[]): BindBox[] {
  const boxes: BindBox[] = [];
  const parents = new Map<string, { id: string; x: number; y: number }>();
  const card = { outline: "roundrect", radius: 24 } as const;
  const cut = { ...card, w: CUT_WIDTH, h: CUT_HEIGHT };

  for (const node of nodes) {
    const { x, y } = node.position;

    if (node.type === "free") {
      const { item } = node.data;
      const { width, height } = itemSize(item);

      boxes.push({ ...card, target: { item: item.id }, x, y, w: width, h: height });
    } else if (node.type === "row") {
      const { row, kind, plan } = node.data;

      if (!row) continue;

      if (kind === "active") {
        parents.set(node.id, { id: row.id, x, y });
        continue;
      }

      plan?.shots.forEach((shot, i) => {
        if (!shot.id) return;
        const at = cutPosition(i);

        boxes.push({ ...cut, target: { row: row.id, cut: shot.id }, x: x + at.x, y: y + at.y });
      });
    } else {
      const parent = node.parentId && parents.get(node.parentId);
      const id = node.data.shot.id;

      if (parent && id)
        boxes.push({
          ...cut,
          target: { row: parent.id, cut: id },
          x: parent.x + x,
          y: parent.y + y,
        });
    }
  }

  return boxes;
}

function bindLookup(figures: readonly FigureGeom[], targets: readonly BindBox[]) {
  return lookupOf([...targets, ...bindBoxes(figures, figureMeasure)]);
}

export function gripFigures(
  figures: readonly CanvasFigure[],
  targets: readonly BindBox[],
  { ids, dx, dy }: { ids: ReadonlySet<string>; dx: number; dy: number },
) {
  const moving = new Set([...ids].map((item) => targetKey({ item })));
  const lookup = bindLookup(figures.map(canvasGeom), targets);
  const move = { moving, lookup, delta: { x: dx, y: dy }, copies: undefined };

  return figures.map((figure) =>
    ids.has(figure.id)
      ? geomToCanvasFigure(translateFigure(canvasGeom(figure), move), figure.rev)
      : figure,
  );
}

export function figureBoxes(
  figures: readonly CanvasFigure[],
  targets: readonly BindBox[],
): CanvasBox[] {
  const geoms = figures.map(canvasGeom);
  const lookup = bindLookup(geoms, targets);

  return geoms.map((figure) => {
    const { x, y, w, h } = figureBounds(figure, lookup, figureMeasure);

    return { id: figure.id, kind: figure.kind, x, y, width: w, height: h, figure, lookup };
  });
}

export function cutRatio(shot: Shot) {
  const picture = shot.still ?? shot.frame;

  return picture ? picture.width / picture.height : 15 / 8;
}

export function cutFrame(shot: Shot) {
  return frameSpace(cutRatio(shot));
}

function clippedAxis(start: number, end: number) {
  const low = clampUnit(start);
  const high = clampUnit(end);
  const size = Math.max(MIN_BOX, high - low);

  return { start: Math.max(0, Math.min(1 - size, (low + high - size) / 2)), size };
}

export function cutFigureTarget(
  plan: Concept,
  shotId: string,
  ids: readonly string[],
): Option.Option<StoryTarget> {
  const index = plan.shots.findIndex((entry) => entry.id === shotId);
  const shot = plan.shots[index];

  if (!shot?.figures) return Option.none();
  const frame = cutFrame(shot);
  const figures = shot.figures.map((entry) => cutGeom(entry, frame));
  const lookup = bindLookup(figures, []);
  const selected = figures.filter((figure) => ids.includes(figure.id));
  const [first, ...others] = selected.map((figure) => figure.id);

  if (first === undefined) return Option.none();
  const boxes = selected.map((figure) => figureBounds(figure, lookup, figureMeasure));

  const x = clippedAxis(
    Math.min(...boxes.map((box) => box.x)) / frame.width,
    Math.max(...boxes.map((box) => box.x + box.w)) / frame.width,
  );

  const y = clippedAxis(
    Math.min(...boxes.map((box) => box.y)) / frame.height,
    Math.max(...boxes.map((box) => box.y + box.h)) / frame.height,
  );

  return Option.some({
    selected: [index + 1],
    shotIds: [shotId],
    figures: [first, ...others],
    region: { x: x.start, y: y.start, w: x.size, h: y.size },
  });
}

export function selectedCutFigures(plan: Concept, target: StoryTarget | undefined) {
  if (!target?.figures) return undefined;
  const shotId = target.shotIds?.[0] ?? plan.shots[target.selected[0] - 1]?.id;

  return shotId ? { shotId, ids: target.figures } : undefined;
}

export function followSelection(rendered: Concept, target: StoryTarget, draft?: Concept) {
  const plan = draft ?? rendered;
  const followed = followShots(plan.shots, target);

  if (Option.isNone(followed)) return followed;
  const current = followed.value;
  const cut = selectedCutFigures(plan, current);

  if (!cut) return followed;
  const next = cutFigureTarget(plan, cut.shotId, cut.ids);

  if (Option.isNone(next)) return followed;
  const region = next.value.region;

  if (
    !current.styleFrames &&
    region?.x === current.region?.x &&
    region?.y === current.region?.y &&
    region?.w === current.region?.w &&
    region?.h === current.region?.h
  )
    return followed;

  return next;
}

export function figureSelection(
  plan: Concept,
  { target, items }: StorySelection,
  ids: readonly string[],
  mode: SelectMode,
  space: FigureSpaceKey,
): StorySelection {
  const cut = selectedCutFigures(plan, target);
  const current = space.kind === "canvas" ? items : cut?.shotId === space.shotId ? cut.ids : [];
  const next = new Set(mode === "replace" ? [] : current);

  for (const id of ids) {
    if (mode === "toggle" && next.has(id)) next.delete(id);
    else next.add(id);
  }

  if (space.kind === "canvas")
    return { target: mode === "replace" || target?.figures ? undefined : target, items: [...next] };

  return {
    target: Option.getOrUndefined(cutFigureTarget(plan, space.shotId, [...next])),
    items: [],
  };
}

export function selectionTarget(
  plan: Concept,
  { target, items }: StorySelection,
  canvas: PlanningCanvas,
): StoryTarget | undefined {
  if (!target) return undefined;
  const { variants, ...single } = target;
  const { styleFrames, ...plain } = single;

  if (target.figures) return plain;

  if (items.length) {
    const selected = new Set(items);

    return canvas.items.some((item) => selected.has(item.id) && isFigure(item)) ? plain : single;
  }

  if (styleFrames) return single;

  if (variants !== undefined) return target;

  return target.selected.every((number) => plan.shots[number - 1]?.frame)
    ? { ...target, styleFrames: true as const }
    : target;
}

const sameTarget = Schema.toEquivalence(BindTarget);

export function retargetCut(
  figures: readonly CanvasFigure[],
  from: BindTarget,
  to: BindTarget,
): CanvasOp[] {
  function change(terminal: Terminal): Terminal {
    if (!terminal.bind || !sameTarget(terminal.bind.to, from)) return terminal;

    return { ...terminal, bind: { ...terminal.bind, to } };
  }

  return figures.flatMap((item): CanvasOp[] => {
    if (item.kind !== "arrow") return [];
    const start = change(item.start);
    const end = change(item.end);

    if (start === item.start && end === item.end) return [];

    return [{ op: "put", item: { ...item, start, end }, expected: { rev: item.rev ?? 0 } }];
  });
}

export function freezeTargets(
  figures: readonly CanvasFigure[],
  targets: readonly BindBox[],
  removed: (target: GeomTarget) => boolean,
): CanvasOp[] {
  const keys = new Set(
    targets.flatMap(({ target }) => (removed(target) ? [targetKey(target)] : [])),
  );

  const geoms = figures.map(canvasGeom);
  const changes = freezeBindings(geoms, keys, bindLookup(geoms, targets));
  const revisions = new Map(figures.map((figure) => [figure.id, figure.rev]));

  return changes.map((figure) => ({
    op: "put",
    item: geomToCanvasFigure(figure),
    expected: { rev: revisions.get(figure.id) ?? 0 },
  }));
}
