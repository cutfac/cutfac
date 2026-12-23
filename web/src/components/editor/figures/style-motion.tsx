import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";

import {
  ArrowMotion,
  type FigureColor,
  type FigureFill,
} from "../../../../../src/core/figureModel.ts";
import type { Messages } from "../../../i18n/index.ts";
import { focusCanvasPane } from "../use-canvas-shortcuts.ts";
import type { figureCommands } from "./figure-commands.ts";
import { figureFill, figureHalo, figureStroke, type InkSpace } from "./figure-palette.ts";

type Edit = ReturnType<typeof figureCommands>;

export function Swatch({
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
      type="button"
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

/** The ink the selection is drawn in, so a cut's swatches show what lands on its picture. */
export function InkDot({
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

export function FillMark({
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

export function MotionFieldset({
  edit,
  labels,
}: {
  edit: Pick<Edit, "figures" | "disabled" | "motion">;
  labels: Messages["canvasFigures"];
}) {
  return (
    <fieldset
      data-figure-style="motion"
      aria-label={labels.motion}
      disabled={edit.disabled}
      className="flex items-center border-l pl-1"
    >
      {ArrowMotion.literals.map((motion) => {
        const pressed = edit.figures.every(
          (item) => item.kind === "arrow" && item.motion === motion,
        );

        const label = labels.motions[motion];

        return (
          <Button
            key={motion}
            type="button"
            size="xs"
            variant={pressed ? "secondary" : "ghost"}
            title={label}
            aria-label={label}
            aria-pressed={pressed}
            onClick={(event) => {
              if (event.detail) focusCanvasPane(event.currentTarget.ownerDocument);
              edit.motion(pressed ? undefined : motion);
            }}
          >
            {label}
          </Button>
        );
      })}
    </fieldset>
  );
}
