import { useLayoutEffect, useRef, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

import {
  DEFAULT_FIGURE_STYLE,
  FigureColor,
  FigureFill,
  FigureSize,
  type FigureStyle,
} from "../../../../../src/core/figureModel.ts";
import { useMessages } from "../../../i18n/index.ts";
import { focusCanvasPane } from "../use-canvas-shortcuts.ts";
import type { figureCommands } from "./figure-commands.ts";
import { figureFill, figureHalo, figureStroke, type InkSpace } from "./figure-palette.ts";
import { setSpaceStyle } from "./figure-tools.ts";

type Edit = ReturnType<typeof figureCommands>;

export function focusStyleRow(view: Window, key: "stroke" | "fill") {
  const row = view.document.querySelector(`[data-figure-style="${key}"]`);

  const choice =
    row?.querySelector<HTMLButtonElement>("button[aria-pressed=true]") ??
    row?.querySelector("button");

  choice?.focus({ preventScroll: true });
}

function Swatch({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="icon-xs"
      variant={pressed ? "secondary" : "ghost"}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={(event) => {
        if (event.detail) focusCanvasPane(event.currentTarget.ownerDocument);
        onClick();
      }}
    >
      {children}
    </Button>
  );
}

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

function usePanelPosition(space: InkSpace, shotNumber: number | undefined) {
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

/** The ink the selection is drawn in, so a cut's swatches show what lands on its picture. */
function InkDot({
  color,
  space,
  pressed,
}: {
  color: FigureColor;
  space: InkSpace;
  pressed: boolean;
}) {
  const ink = figureStroke(color, space);
  const halo = figureHalo(color, space);

  return (
    <svg className="size-5" viewBox="0 0 20 20" aria-hidden>
      {halo !== undefined && (
        <circle cx="10" cy="10" r="7" fill={halo.color} opacity={halo.opacity} />
      )}
      <circle cx="10" cy="10" r="6" fill={ink} />
      {pressed && (
        <circle
          cx="10"
          cy="10"
          r="9"
          fill="none"
          stroke={halo === undefined ? ink : "currentColor"}
          strokeWidth="1.5"
        />
      )}
    </svg>
  );
}

function FillMark({
  color,
  fill,
  space,
}: {
  color: FigureColor;
  fill: FigureFill;
  space: InkSpace;
}) {
  const ink = figureStroke(color, space);
  const halo = figureHalo(color, space);

  const under =
    halo === undefined ? undefined : { stroke: halo.color, strokeWidth: 3, opacity: halo.opacity };

  return (
    <svg className="size-4" viewBox="0 0 16 16" aria-hidden>
      {under !== undefined && (
        <rect x="1" y="1" width="14" height="14" rx="3" fill="none" {...under} />
      )}
      <rect
        x="1"
        y="1"
        width="14"
        height="14"
        rx="3"
        stroke={ink}
        fill={figureFill(color, fill, space)}
      />
      {fill === "none" && (
        <>
          {under !== undefined && <path d="M3 13 13 3" {...under} />}
          <path d="M3 13 13 3" stroke={ink} />
        </>
      )}
    </svg>
  );
}

export function StylePanel({
  edit,
  space,
  shotNumber,
}: {
  edit: Edit;
  space: InkSpace;
  shotNumber?: number | undefined;
}) {
  const t = useMessages().canvasFigures;
  const ref = usePanelPosition(space, shotNumber);

  const fills = edit.figures.flatMap((item) =>
    item.kind === "rect" || item.kind === "ellipse" ? [item.fill ?? DEFAULT_FIGURE_STYLE.fill] : [],
  );

  const ink = edit.figures[0]?.color ?? DEFAULT_FIGURE_STYLE.color;

  function apply(patch: Partial<FigureStyle>) {
    setSpaceStyle(space, patch);
    edit.style(patch);
  }

  return (
    <div
      ref={ref}
      data-figure-ui
      className="pointer-events-auto absolute bottom-full left-1/2 mb-2 flex w-max max-w-full [translate:calc(-50%_+_var(--shift,0px))_calc(-1_*_var(--lift,0px))] flex-wrap items-center justify-center gap-1 rounded-2xl bg-popover p-1 text-muted-foreground shadow-md ring-1 ring-foreground/10"
    >
      <fieldset
        data-figure-style="stroke"
        aria-label={t.stroke}
        disabled={edit.disabled}
        className="flex"
      >
        {FigureColor.literals.map((color) => {
          const pressed = edit.figures.every(
            (item) => (item.color ?? DEFAULT_FIGURE_STYLE.color) === color,
          );

          return (
            <Swatch
              key={color}
              label={t.colors[color]}
              pressed={pressed}
              onClick={() => apply({ color })}
            >
              <InkDot color={color} space={space} pressed={pressed} />
            </Swatch>
          );
        })}
      </fieldset>
      <fieldset
        aria-label={t.size}
        data-figure-style="size"
        disabled={edit.disabled}
        className="flex border-l pl-1"
      >
        {FigureSize.literals.map((size) => (
          <Swatch
            key={size}
            label={t.sizes[size]}
            pressed={edit.figures.every(
              (item) => (item.size ?? DEFAULT_FIGURE_STYLE.size) === size,
            )}
            onClick={() => apply({ size })}
          >
            <span className="text-xs">{size.toUpperCase()}</span>
          </Swatch>
        ))}
      </fieldset>
      {fills.length > 0 && (
        <fieldset
          data-figure-style="fill"
          aria-label={t.fill}
          disabled={edit.disabled}
          className="flex border-l pl-1"
        >
          {FigureFill.literals.map((fill) => (
            <Swatch
              key={fill}
              label={t.fills[fill]}
              pressed={fills.every((value) => value === fill)}
              onClick={() => apply({ fill })}
            >
              <FillMark color={ink} fill={fill} space={space} />
            </Swatch>
          ))}
        </fieldset>
      )}
    </div>
  );
}
