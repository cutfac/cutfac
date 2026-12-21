import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "@/lib/utils";

import { FIGURE_FONT, type ResolvedConnector } from "../../../../../src/core/figureModel.ts";
import { useMessages } from "../../../i18n/index.ts";
import { figureEngine } from "./figure-engine.ts";
import { hasLabel, labelLayout } from "./figure-label.ts";
import { figureHalo, figureStroke } from "./figure-palette.ts";
import { commitText, textOrigin, type TextTarget } from "./figure-text-commit.ts";
import { LINE_HEIGHT, layoutText } from "./figure-text.ts";

/** The longest figure text the board stores (`FigureText` in canvasFigure.ts). */
const MAX_FIGURE_TEXT = 2000;

export interface FigureTextEditorProps {
  readonly target: TextTarget;
  readonly resolved: ResolvedConnector | undefined;
  /** CSS pixels per space unit inside the editor's container. */
  readonly unit: number;
}

function placement(target: TextTarget, resolved: ResolvedConnector | undefined, value: string) {
  const { geom } = target;
  const font = FIGURE_FONT[geom.style.size];

  if (geom.kind === "text") {
    const layout = layoutText(value, geom.style.size, geom.w);

    return {
      x: geom.x,
      y: geom.y,
      w: geom.w ?? layout.widest + font * 0.5,
      h: layout.h,
      align: "left" as const,
    };
  }

  if (!hasLabel(geom)) return undefined;
  const layout = labelLayout(geom, resolved, value);
  const w = layout.wrap ?? layout.w + font * 0.5;

  return {
    x: layout.center.x - w / 2,
    y: layout.center.y - layout.h / 2,
    w,
    h: layout.h,
    align: "center" as const,
  };
}

const composing = (event: KeyboardEvent<HTMLTextAreaElement>) =>
  event.nativeEvent.isComposing || event.keyCode === 229;

export function FigureTextEditor({ target, resolved, unit }: FigureTextEditorProps) {
  const t = useMessages().canvasFigures;
  const { geom } = target;
  const [origin] = useState(() => textOrigin(target));
  const [board] = useState(figureEngine.generation);
  const [value, setValue] = useState(origin.text);
  const field = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(origin.text);
  const done = useRef(false);
  const mounted = useRef(false);
  const committed = useRef(target);

  useLayoutEffect(() => {
    committed.current = target;
  });

  const finish = () => {
    if (done.current) return;
    done.current = true;

    if (board === figureEngine.generation()) commitText(committed.current, latest.current, origin);
  };

  useEffect(() => {
    const element = field.current;

    if (element === null) return;
    mounted.current = true;
    element.focus({ preventScroll: true });

    if (latest.current !== "") element.select();
    const view = element.ownerDocument.defaultView;

    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(element)) finish();
    };

    view?.addEventListener("pointerdown", outside, true);

    return () => {
      mounted.current = false;
      view?.removeEventListener("pointerdown", outside, true);
      // StrictMode remounts right after this cleanup; only a real unmount ends the edit.
      queueMicrotask(() => {
        if (!mounted.current) finish();
      });
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- one editing session per mount
  }, []);

  const place = placement(target, resolved, value);

  if (place === undefined) return null;
  const font = FIGURE_FONT[geom.style.size];
  const { color } = geom.style;
  const halo = figureHalo(color, target.space.kind);

  const box = cn(
    "absolute top-(--y) left-(--x) z-2001 h-(--h) w-(--w) resize-none overflow-hidden border-0 bg-transparent p-0 font-sans text-(length:--font) leading-(--leading) wrap-anywhere whitespace-pre-wrap outline-none",
    place.align === "center" ? "text-center" : "text-left",
    geom.kind === "arrow" && "rounded-sm",
  );

  return (
    <div
      className="contents"
      style={{
        "--x": `${place.x * unit}px`,
        "--y": `${place.y * unit}px`,
        "--w": `${place.w * unit}px`,
        "--h": `${Math.max(place.h, font * LINE_HEIGHT) * unit}px`,
        "--font": `${font * unit}px`,
        "--leading": LINE_HEIGHT,
        "--ink": figureStroke(color, target.space.kind),
        "--halo": halo?.color,
        "--halo-opacity": halo?.opacity,
        "--halo-width": halo === undefined ? undefined : `${halo.spread * 2 * unit}px`,
      }}
    >
      {halo !== undefined && (
        <textarea
          aria-hidden
          tabIndex={-1}
          readOnly
          value={value}
          rows={1}
          className={cn(
            box,
            "pointer-events-none text-(color:--halo) opacity-(--halo-opacity) [-webkit-text-stroke:var(--halo-width)_var(--halo)]",
            geom.kind === "arrow" && "bg-(--halo)",
          )}
        />
      )}
      <textarea
        ref={field}
        data-figure-ui=""
        data-figure-editor=""
        aria-label={t.editText}
        value={value}
        maxLength={MAX_FIGURE_TEXT}
        rows={1}
        spellCheck={false}
        className={cn(
          box,
          "pointer-events-auto text-(color:--ink) select-text",
          geom.kind === "arrow" && halo === undefined && "bg-background/85",
        )}
        onChange={(event) => {
          latest.current = event.target.value;
          setValue(event.target.value);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();

          if (composing(event)) return;

          if (
            event.key === "Escape" ||
            (event.key === "Enter" && (event.metaKey || event.ctrlKey))
          ) {
            event.preventDefault();
            finish();
          }
        }}
        onPointerDown={(event) => event.stopPropagation()}
      />
    </div>
  );
}
