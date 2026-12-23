import {
  DEFAULT_FIGURE_STYLE,
  FigureColor,
  FigureFill,
  FigureSize,
  type FigureStyle,
} from "../../../../../src/core/figureModel.ts";
import { useMessages } from "../../../i18n/index.ts";
import type { figureCommands } from "./figure-commands.ts";
import type { InkSpace } from "./figure-palette.ts";
import { setSpaceStyle } from "./figure-tools.ts";
import { FillMark, InkDot, MotionFieldset, Swatch } from "./style-motion.tsx";
import { usePanelPosition } from "./style-panel-position.ts";

export {
  stylePanelOffset,
  promptContainer,
  type PanelRect,
  type StylePanelOffset,
} from "./style-panel-position.ts";

type Edit = ReturnType<typeof figureCommands>;

export function focusStyleRow(view: Window, key: "stroke" | "fill") {
  const row = view.document.querySelector(`[data-figure-style="${key}"]`);

  const choice =
    row?.querySelector<HTMLButtonElement>("button[aria-pressed=true]") ??
    row?.querySelector("button");

  choice?.focus({ preventScroll: true });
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
  const arrowsOnly = edit.figures.length > 0 && edit.figures.every((item) => item.kind === "arrow");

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
      {arrowsOnly && <MotionFieldset edit={edit} labels={t} />}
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
