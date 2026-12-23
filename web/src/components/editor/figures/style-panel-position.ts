import { useLayoutEffect, useRef } from "react";

import type { InkSpace } from "./figure-palette.ts";

export interface PanelRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface StylePanelOffset {
  readonly lift: number;
  readonly shift: number;
}

interface StylePanelOffsetInput {
  readonly panel: PanelRect;
  readonly toolsTop: number;
  readonly stage: PanelRect;
  readonly obstacles: readonly PanelRect[];
  readonly avoid?: PanelRect | undefined;
}

const PANEL_GAP = 8;

const WATCH_STYLE = { attributes: true, attributeFilter: ["style"] };

function panelOverlaps(a: PanelRect, b: PanelRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function overlapArea(a: PanelRect, b: PanelRect): number {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);

  return width > 0 && height > 0 ? width * height : 0;
}

/** How far the figure style panel moves above the tools, clear of prompts and cut artwork. */
export function stylePanelOffset({
  panel,
  toolsTop,
  stage,
  obstacles,
  avoid,
}: StylePanelOffsetInput): StylePanelOffset {
  const bottom = toolsTop - PANEL_GAP;
  const height = panel.bottom - panel.top;
  const width = panel.right - panel.left;
  const maxLift = Math.max(0, bottom - height - (stage.top + PANEL_GAP));
  const sorted = obstacles.toSorted((a, b) => b.bottom - a.bottom);

  const panelAt = (lift: number, shift: number): PanelRect => ({
    left: panel.left + shift,
    right: panel.right + shift,
    top: bottom - lift - height,
    bottom: bottom - lift,
  });

  const clearAt = (lift: number, shift: number) =>
    !sorted.some((rect) => panelOverlaps(panelAt(lift, shift), rect));

  const liftAbove = (lift: number, shift: number) =>
    Math.min(
      sorted.reduce(
        (next, rect) =>
          panelOverlaps(panelAt(next, shift), rect) ? bottom - rect.top + PANEL_GAP : next,
        lift,
      ),
      maxLift,
    );

  const avoiding = (offset: StylePanelOffset) =>
    avoid === undefined || overlapArea(panelAt(offset.lift, offset.shift), avoid) === 0;

  const baseLift = liftAbove(0, 0);
  const baseAvoid = avoid === undefined ? 0 : overlapArea(panelAt(baseLift, 0), avoid);

  if (baseAvoid === 0 && clearAt(baseLift, 0)) return { lift: baseLift, shift: 0 };

  const aboveStart = avoid === undefined ? -1 : bottom - (avoid.top - PANEL_GAP);

  const aboveLift = aboveStart >= 0 && aboveStart <= maxLift ? liftAbove(aboveStart, 0) : undefined;

  const centered = [baseLift, ...(aboveLift === undefined ? [] : [aboveLift]), maxLift, 0].filter(
    (lift) => lift >= 0 && lift <= maxLift && clearAt(lift, 0),
  );

  const centeredClear = centered.filter((lift) => avoiding({ lift, shift: 0 }));

  if (centeredClear.length > 0) return { lift: Math.min(...centeredClear), shift: 0 };

  const minLeft = stage.left + PANEL_GAP;
  const maxLeft = Math.max(minLeft, stage.right - PANEL_GAP - width);
  const edges: number[] = [];

  if (avoid !== undefined) edges.push(avoid.left - PANEL_GAP - width, avoid.right + PANEL_GAP);

  for (const obs of sorted) edges.push(obs.left - PANEL_GAP - width, obs.right + PANEL_GAP);

  const sideShifts = [...new Set(edges)].flatMap((left) =>
    left >= minLeft && left <= maxLeft ? [left - panel.left] : [],
  );

  const sideCandidates = sideShifts.flatMap((shift) =>
    [liftAbove(0, shift), maxLift].flatMap((lift) =>
      lift >= 0 && lift <= maxLift && clearAt(lift, shift) ? [{ lift, shift }] : [],
    ),
  );

  const sideClear = sideCandidates
    .filter(avoiding)
    .toSorted(
      (a, b) => Math.abs(a.shift) - Math.abs(b.shift) || a.lift - b.lift || a.shift - b.shift,
    );

  if (sideClear[0] !== undefined) return sideClear[0];

  const pool = [...centered.map((lift) => ({ lift, shift: 0 })), ...sideCandidates];

  const areaAt = (offset: StylePanelOffset) =>
    avoid === undefined ? 0 : overlapArea(panelAt(offset.lift, offset.shift), avoid);

  const best = pool.toSorted(
    (a, b) => areaAt(a) - areaAt(b) || a.lift - b.lift || Math.abs(a.shift) - Math.abs(b.shift),
  )[0];

  return best ?? { lift: baseLift, shift: 0 };
}

/** The floating prompt wrapper whose children the style panel keeps clear of. */
export function promptContainer(canvas: Pick<Element, "querySelector"> | null | undefined) {
  return (
    canvas?.querySelector("[data-story-prompt]") ??
    canvas?.querySelector("textarea[name=prompt]")?.closest(".absolute")?.parentElement ??
    null
  );
}

export function usePanelPosition(space: InkSpace, shotNumber: number | undefined) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = ref.current;
    const tools = panel?.parentElement;
    const stage = tools?.parentElement;
    const view = panel?.ownerDocument.defaultView;

    if (!panel || !tools || !stage || !view) return;

    const canvas = tools.closest("[data-story-canvas]");
    const viewport = canvas?.querySelector(".react-flow__viewport");

    const measure = () => {
      const toolsRect = tools.getBoundingClientRect();
      const { top, bottom, width } = panel.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      const centerLeft = (toolsRect.left + toolsRect.right - width) / 2;

      const controls = Array.from(promptContainer(canvas)?.children ?? []);

      const avoid =
        space === "cut" && shotNumber !== undefined
          ? (canvas?.querySelector(`[data-story-shot="${shotNumber}"] [data-story-frame]`) ??
            canvas?.querySelector(`[data-story-shot="${shotNumber}"] [data-cut-picture]`))
          : null;

      const { lift, shift } = stylePanelOffset({
        panel: { left: centerLeft, top, right: centerLeft + width, bottom },
        toolsTop: toolsRect.top,
        stage: stageRect,
        obstacles: controls.map((node) => node.getBoundingClientRect()),
        avoid: avoid?.getBoundingClientRect(),
      });

      if (panel.style.getPropertyValue("--lift") !== `${lift}px`)
        panel.style.setProperty("--lift", `${lift}px`);

      if (panel.style.getPropertyValue("--shift") !== `${shift}px`)
        panel.style.setProperty("--shift", `${shift}px`);
    };

    let frame: number | undefined;

    const schedule = () => {
      if (frame !== undefined) return;

      frame = view.requestAnimationFrame(() => {
        frame = undefined;
        measure();
      });
    };

    measure();

    const resize = new view.ResizeObserver(schedule);

    for (const target of [panel, tools, stage]) resize.observe(target);

    const viewportMoves = new view.MutationObserver(schedule);

    if (viewport) viewportMoves.observe(viewport, WATCH_STYLE);

    const promptMoves = new view.MutationObserver(schedule);
    const promptResize = new view.ResizeObserver(schedule);
    let promptNode: Element | undefined;

    const bindPrompt = () => {
      const next = promptContainer(canvas) ?? undefined;

      if (next === promptNode) return;

      for (const observer of [promptMoves, promptResize]) observer.disconnect();

      promptNode = next;

      if (promptNode === undefined) return;

      promptMoves.observe(promptNode, { ...WATCH_STYLE, subtree: true });
      promptResize.observe(promptNode);

      for (const control of Array.from(promptNode.children)) promptResize.observe(control);
    };

    bindPrompt();

    const rebind = (bind: () => void) => () => {
      bind();
      schedule();
    };

    const stageMoves = new view.MutationObserver(rebind(bindPrompt));
    const cutMoves = new view.MutationObserver(schedule);
    const cutResize = new view.ResizeObserver(schedule);

    const bindCut = () => {
      for (const observer of [cutMoves, cutResize]) observer.disconnect();

      if (space !== "cut" || shotNumber === undefined) return;

      const shot = canvas?.querySelector(`[data-story-shot="${shotNumber}"]`);

      if (!shot) return;

      cutMoves.observe(shot, WATCH_STYLE);

      for (let node = shot.parentElement; node; node = node.parentElement)
        if (node.matches(".react-flow__node")) cutMoves.observe(node, WATCH_STYLE);

      const picture =
        shot.querySelector("[data-story-frame]") ?? shot.querySelector("[data-cut-picture]");

      if (picture) cutResize.observe(picture);
    };

    const nodesMoves = new view.MutationObserver(rebind(bindCut));
    const nodes = canvas?.querySelector(".react-flow__nodes");

    bindCut();
    stageMoves.observe(stage, { childList: true });

    if (nodes) nodesMoves.observe(nodes, { childList: true });

    return () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);

      resize.disconnect();
      viewportMoves.disconnect();
      promptMoves.disconnect();
      promptResize.disconnect();
      stageMoves.disconnect();
      cutMoves.disconnect();
      cutResize.disconnect();
      nodesMoves.disconnect();
    };
  }, [space, shotNumber]);

  return ref;
}
