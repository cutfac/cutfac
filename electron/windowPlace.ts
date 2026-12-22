import { Option, Schema } from "effect";

/** A rectangle on the desktop, in screen points. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Size = Pick<Rect, "width" | "height">;

/** Where the window was, at its normal size even when maximized or full screen. */
export const WindowPlace = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
  maximized: Schema.Boolean,
});

export type WindowPlace = typeof WindowPlace.Type;

export const decodeWindowPlace = Schema.decodeUnknownOption(WindowPlace);

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

const fit = (saved: Size, screen: Size | undefined): Size => ({
  width: Math.round(Math.min(saved.width, screen?.width ?? saved.width)),
  height: Math.round(Math.min(saved.height, screen?.height ?? saved.height)),
});

/**
 * Where the window opens again: on the screen it mostly sat on, made to fit inside it. A window on
 * none of today's screens keeps its size, up to the first screen's, and the system places it.
 */
export function placeWindow(saved: Rect, screens: readonly Rect[]): Size & Partial<Rect> {
  const screen = screens.toSorted((a, b) => overlap(saved, b) - overlap(saved, a))[0];

  if (screen === undefined || overlap(saved, screen) === 0) return fit(saved, screens[0]);

  const { width, height } = fit(saved, screen);

  return {
    x: Math.round(clamp(saved.x, screen.x, screen.x + screen.width - width)),
    y: Math.round(clamp(saved.y, screen.y, screen.y + screen.height - height)),
    width,
    height,
  };
}

const decodePosition = Schema.decodeUnknownOption(Schema.FiniteFromString.check(Schema.isInt()));

const decodeExtent = Schema.decodeUnknownOption(
  Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
);

export interface WindowFeatures {
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
}

type MutableWindowFeatures = { -readonly [Key in keyof WindowFeatures]: WindowFeatures[Key] };

/** Reads the position and size a `window.open` feature string asks for. */
export function parseWindowFeatures(features: string): WindowFeatures {
  const result: MutableWindowFeatures = {};

  for (const part of features.split(",")) {
    const separator = part.indexOf("=");

    if (separator < 0) continue;

    const key = part.slice(0, separator).trim().toLowerCase();
    const value = part.slice(separator + 1).trim();

    if (value === "") continue;

    if (key === "left" || key === "top") {
      const parsed = decodePosition(value);

      if (Option.isNone(parsed)) continue;

      if (key === "left") result.x = parsed.value;
      else result.y = parsed.value;
    } else if (key === "width" || key === "height") {
      const parsed = decodeExtent(value);

      if (Option.isNone(parsed)) continue;

      if (key === "width") result.width = parsed.value;
      else result.height = parsed.value;
    }
  }

  return result;
}

export interface DetachedWindowInput {
  readonly opener: Rect;
  readonly stored?: Partial<Rect> | undefined;
  readonly preferred: { readonly width: number; readonly height: number };
  readonly screens: readonly Rect[];
  readonly minPopup?: { readonly width: number; readonly height: number };
  readonly minOpener?: { readonly width: number; readonly height: number };
  readonly canTileOpener?: boolean;
}

export interface DetachedWindowPlacement {
  readonly popup: Rect;
  readonly opener?: Rect;
}

function storedRect(stored: Partial<Rect> | undefined): Rect | undefined {
  if (stored === undefined) return undefined;

  const { x, y, width, height } = stored;

  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  )
    return undefined;

  return { x, y, width, height };
}

function topInside(workArea: Rect, height: number, top: number): number {
  const high = workArea.y + workArea.height - height;

  return Math.round(clamp(top, workArea.y, Math.max(workArea.y, high)));
}

function leftInside(workArea: Rect, width: number, left: number): number {
  const high = workArea.x + workArea.width - width;

  return Math.round(clamp(left, workArea.x, Math.max(workArea.x, high)));
}

function otherScreens(
  opener: Rect,
  workArea: Rect,
  screens: readonly Rect[],
  minWidth: number,
  minHeight: number,
): readonly Rect[] {
  const centerX = opener.x + opener.width / 2;
  const centerY = opener.y + opener.height / 2;
  const others: Array<{ readonly screen: Rect; readonly distance: number }> = [];

  for (const screen of screens) {
    if (screen === workArea || screen.width < minWidth || screen.height < minHeight) continue;

    const dx = screen.x + screen.width / 2 - centerX;
    const dy = screen.y + screen.height / 2 - centerY;

    others.push({ screen, distance: dx * dx + dy * dy });
  }

  return others.toSorted((a, b) => a.distance - b.distance).map((entry) => entry.screen);
}

function sliceOnScreen(
  opener: Rect,
  other: Rect,
  preferredWidth: number,
  minWidth: number,
): { readonly x: number; readonly width: number } | undefined {
  const rightStart = Math.max(other.x, opener.x + opener.width);
  const rightWidth = other.x + other.width - rightStart;

  if (rightWidth >= minWidth)
    return {
      x: Math.round(rightStart),
      width: Math.round(Math.min(preferredWidth, rightWidth)),
    };

  const leftEnd = Math.min(other.x + other.width, opener.x);
  const leftWidth = leftEnd - other.x;

  if (leftWidth >= minWidth) {
    const width = Math.round(Math.min(preferredWidth, leftWidth));

    return { x: Math.round(leftEnd - width), width };
  }

  return undefined;
}

function verticalSliceOnScreen(
  opener: Rect,
  other: Rect,
  preferredHeight: number,
  minHeight: number,
): { readonly y: number; readonly height: number } | undefined {
  const belowStart = Math.max(other.y, opener.y + opener.height);
  const belowHeight = other.y + other.height - belowStart;

  if (belowHeight >= minHeight)
    return {
      y: Math.round(belowStart),
      height: Math.round(Math.min(preferredHeight, belowHeight)),
    };

  const aboveEnd = Math.min(other.y + other.height, opener.y);
  const aboveHeight = aboveEnd - other.y;

  if (aboveHeight >= minHeight) {
    const height = Math.round(Math.min(preferredHeight, aboveHeight));

    return { y: Math.round(aboveEnd - height), height };
  }

  return undefined;
}

/**
 * Where a detached canvas window opens: the user's stored spot when it is still on a screen, else
 * beside the opener, splitting the opener with it when the screen has no room alongside.
 */
export function placeDetachedWindow(input: DetachedWindowInput): DetachedWindowPlacement {
  const { opener, stored, preferred, screens } = input;
  const saved = storedRect(stored);

  if (saved !== undefined && screens.some((screen) => overlap(saved, screen) > 0)) {
    const placed = placeWindow(saved, screens);

    if (placed.x !== undefined && placed.y !== undefined)
      return {
        popup: { x: placed.x, y: placed.y, width: placed.width, height: placed.height },
      };
  }

  if (screens.length === 0)
    return {
      popup: {
        x: opener.x + opener.width,
        y: opener.y,
        width: preferred.width,
        height: preferred.height,
      },
    };

  let workArea = screens[0]!;
  let most = overlap(opener, workArea);

  for (const screen of screens) {
    const shared = overlap(opener, screen);

    if (shared > most) {
      most = shared;
      workArea = screen;
    }
  }

  const minWidth = input.minPopup?.width ?? 600;
  const minHeight = input.minPopup?.height ?? 480;
  const minOpenerWidth = input.minOpener?.width ?? 600;

  const height = Math.round(
    clamp(
      Math.min(preferred.height, workArea.height),
      Math.min(minHeight, workArea.height),
      workArea.height,
    ),
  );

  const y = topInside(workArea, height, opener.y);
  const rightSpace = workArea.x + workArea.width - (opener.x + opener.width);

  if (rightSpace >= minWidth) {
    const width = Math.round(Math.min(preferred.width, rightSpace));

    return { popup: { x: Math.round(opener.x + opener.width), y, width, height } };
  }

  const leftSpace = opener.x - workArea.x;

  if (leftSpace >= minWidth) {
    const width = Math.round(Math.min(preferred.width, leftSpace));

    return { popup: { x: Math.round(opener.x - width), y, width, height } };
  }

  const others = otherScreens(opener, workArea, screens, minWidth, minHeight);

  for (const other of others) {
    const popupHeight = Math.round(Math.min(preferred.height, other.height));
    const width = Math.round(Math.min(preferred.width, other.width));

    if (overlap(opener, other) === 0)
      return {
        popup: {
          x: Math.round(other.x + (other.width - width) / 2),
          y: Math.round(other.y + (other.height - popupHeight) / 2),
          width,
          height: popupHeight,
        },
      };

    const horizontal = sliceOnScreen(opener, other, preferred.width, minWidth);

    if (horizontal !== undefined)
      return {
        popup: {
          x: horizontal.x,
          y: topInside(other, popupHeight, opener.y),
          width: horizontal.width,
          height: popupHeight,
        },
      };

    const vertical = verticalSliceOnScreen(opener, other, preferred.height, minHeight);

    if (vertical !== undefined)
      return {
        popup: {
          x: leftInside(other, width, opener.x),
          y: vertical.y,
          width,
          height: vertical.height,
        },
      };
  }

  const minOpenerHeight = input.minOpener?.height ?? minHeight;

  if (
    input.canTileOpener !== false &&
    workArea.width >= minOpenerWidth + minWidth &&
    workArea.height >= Math.max(minOpenerHeight, minHeight)
  ) {
    const leftWidth = Math.max(
      minOpenerWidth,
      Math.min(Math.floor(workArea.width / 2), workArea.width - minWidth),
    );

    const rightWidth = workArea.width - leftWidth;
    const top = Math.round(workArea.y);
    const tiledHeight = Math.round(workArea.height);

    return {
      opener: { x: Math.round(workArea.x), y: top, width: leftWidth, height: tiledHeight },
      popup: {
        x: Math.round(workArea.x + leftWidth),
        y: top,
        width: rightWidth,
        height: tiledHeight,
      },
    };
  }

  const ownVertical = verticalSliceOnScreen(opener, workArea, preferred.height, minHeight);

  if (ownVertical !== undefined) {
    const width = Math.round(Math.min(preferred.width, workArea.width));

    return {
      popup: {
        x: leftInside(workArea, width, opener.x),
        y: ownVertical.y,
        width,
        height: ownVertical.height,
      },
    };
  }

  const other = others[0];

  if (other !== undefined) {
    const popupHeight = Math.round(Math.min(preferred.height, other.height));
    const width = Math.round(Math.min(preferred.width, other.width));

    return {
      popup: {
        x: Math.round(other.x + (other.width - width) / 2),
        y: Math.round(other.y + (other.height - popupHeight) / 2),
        width,
        height: popupHeight,
      },
    };
  }

  const width = Math.round(Math.min(preferred.width, workArea.width));

  return {
    popup: { x: Math.round(workArea.x + workArea.width - width), y, width, height },
  };
}
