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

function usePanelPosition() {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = ref.current;
    const tools = panel?.parentElement;
    const view = panel?.ownerDocument.defaultView;

    if (!panel || !tools || !view) return;
    const stage = tools.parentElement;
    const canvas = tools.closest("[data-story-canvas]");

    const prompt = canvas
      ?.querySelector("textarea[name=prompt]")
      ?.closest(".absolute")?.parentElement;

    const controls = Array.from(prompt?.children ?? []);

    const position = () => {
      const bottom = tools.getBoundingClientRect().top - 8;
      const { left, right, height } = panel.getBoundingClientRect();
      const stageTop = stage?.getBoundingClientRect().top;

      const maxLift =
        stageTop === undefined ? Infinity : Math.max(0, bottom - height - (stageTop + 8));

      let lift = 0;

      const obstacles = controls
        .map((node) => node.getBoundingClientRect())
        .toSorted((a, b) => b.bottom - a.bottom);

      for (const rect of obstacles) {
        if (
          rect.right > left &&
          rect.left < right &&
          rect.bottom > bottom - lift - height &&
          rect.top < bottom - lift
        )
          lift = bottom - rect.top + 8;
      }

      panel.style.setProperty("--lift", `${Math.min(lift, maxLift)}px`);
    };

    position();
    const observer = new view.ResizeObserver(position);
    observer.observe(panel);
    observer.observe(tools);

    if (stage) observer.observe(stage);

    const moves = new view.MutationObserver(position);

    for (const control of controls) observer.observe(control);

    if (prompt)
      moves.observe(prompt, { subtree: true, attributes: true, attributeFilter: ["style"] });

    return () => {
      observer.disconnect();
      moves.disconnect();
    };
  }, []);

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

export function StylePanel({ edit, space }: { edit: Edit; space: InkSpace }) {
  const t = useMessages().canvasFigures;
  const ref = usePanelPosition();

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
      className="pointer-events-auto absolute bottom-full left-1/2 mb-2 flex w-max max-w-full -translate-x-1/2 -translate-y-(--lift) flex-wrap items-center justify-center gap-1 rounded-2xl bg-popover p-1 text-muted-foreground shadow-md ring-1 ring-foreground/10"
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
