import { FIGURE_FONT, type FigureSize } from "../../../../../src/core/figureModel.ts";
import type { Measure } from "../../../../../src/core/figureOutline.ts";

export const LINE_HEIGHT = 1.3;

export interface TextLayout {
  readonly lines: readonly string[];
  /** The wrap width, or the widest line for auto-width text. */
  readonly w: number;
  readonly h: number;
  readonly widest: number;
}

/** Narrowest a text box gets, as a share of its font size, when its text gives no wider glyph. */
const MIN_TEXT_EM = 0.6;

const WIDE =
  /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}　-〿＀-｠￠-￦]/u;

let context: CanvasRenderingContext2D | null | undefined;

let source: Document | undefined;

let family = "";

const cache = new Map<string, TextLayout>();

const glyphs = new Map<string, number>();

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Measures with the document the canvas is shown in, which may be a detached window. */
export function measureIn(view: Window): void {
  if (source === view.document) return;
  source = view.document;
  context = undefined;
  cache.clear();
  glyphs.clear();
}

function measurer(): CanvasRenderingContext2D | null {
  if (context !== undefined) return context;

  const document =
    source ?? (typeof globalThis.document === "undefined" ? undefined : globalThis.document);

  if (document === undefined) {
    context = null;

    return context;
  }

  const canvas = document.createElement("canvas");
  context = canvas.getContext("2d");

  if (context === null) return null;
  family = document.defaultView?.getComputedStyle(document.body).fontFamily ?? "";

  return context;
}

/** Without a canvas: wide scripts take a full em, everything else a little over half. */
function estimate(text: string, font: number): number {
  let width = 0;

  for (const { segment } of graphemes.segment(text))
    width += (WIDE.test(segment) ? 1 : MIN_TEXT_EM) * font;

  return width;
}

function widthOf(text: string, font: number): number {
  const ctx = measurer();

  if (ctx === null) return estimate(text, font);
  ctx.font = `${font}px ${family}`;

  return ctx.measureText(text).width;
}

function glyphWidth(segment: string, font: number): number {
  const key = `${font}|${segment}`;
  const known = glyphs.get(key);

  if (known !== undefined) return known;
  const width = widthOf(segment, font);

  if (glyphs.size > 4000) glyphs.clear();
  glyphs.set(key, width);

  return width;
}

function wrapParagraph(paragraph: string, max: number, font: number): string[] {
  const lines: string[] = [];
  let line = "";

  const place = (piece: string) => {
    if (line === "" || widthOf((line + piece).trimEnd(), font) <= max) {
      line += piece;

      return;
    }

    lines.push(line.trimEnd());
    line = "";
    place(piece.trimStart());
  };

  for (const word of paragraph.split(/(?<=\s)/u)) {
    if (widthOf(word.trimEnd(), font) <= max) {
      place(word);
      continue;
    }

    for (const { segment } of graphemes.segment(word)) place(segment);
  }

  lines.push(line);

  return lines;
}

export function layoutText(text: string, size: FigureSize, wrap?: number): TextLayout {
  const key = `${size}|${wrap ?? ""}|${text}`;
  const known = cache.get(key);

  if (known !== undefined) return known;
  const font = FIGURE_FONT[size];
  const paragraphs = text.split("\n");

  const lines =
    wrap === undefined
      ? paragraphs
      : paragraphs.flatMap((paragraph) => wrapParagraph(paragraph, wrap, font));

  const widest = Math.ceil(
    Math.max(minTextWidth(size), ...lines.map((line) => widthOf(line, font))),
  );

  const layout = { lines, w: wrap ?? widest, h: lines.length * font * LINE_HEIGHT, widest };

  if (cache.size > 2000) cache.clear();
  cache.set(key, layout);

  return layout;
}

/** The narrowest wrap width that still fits the widest single character of `text`. */
export function minTextWidth(size: FigureSize, text = ""): number {
  const font = FIGURE_FONT[size];
  let widest = font * MIN_TEXT_EM;

  for (const { segment } of graphemes.segment(text))
    if (segment.trim() !== "") widest = Math.max(widest, glyphWidth(segment, font));

  return Math.ceil(widest);
}

export const figureMeasure: Measure = (geom) => {
  const { w, h } = layoutText(geom.text, geom.style.size, geom.w);

  return { w, h };
};
