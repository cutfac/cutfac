import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import {
  decodeWindowPlace,
  parseWindowFeatures,
  placeDetachedWindow,
  placeWindow,
} from "../electron/windowPlace.ts";

const LAPTOP = { x: 0, y: 25, width: 1512, height: 920 };

// A larger screen to the laptop's right.
const MONITOR = { x: 1512, y: -300, width: 2560, height: 1415 };

describe("placing the window again", () => {
  test("a window that still fits opens where it was", () => {
    const saved = { x: 100, y: 80, width: 1280, height: 800 };

    expect(placeWindow(saved, [LAPTOP, MONITOR])).toEqual(saved);
    expect(placeWindow({ ...saved, x: 2000 }, [LAPTOP, MONITOR])).toEqual({ ...saved, x: 2000 });
  });

  test("it opens on the screen it mostly sat on, pulled inside it", () => {
    expect(placeWindow({ x: 1300, y: 100, width: 1280, height: 800 }, [LAPTOP, MONITOR])).toEqual({
      x: 1512,
      y: 100,
      width: 1280,
      height: 800,
    });
  });

  test("a window bigger than its screen shrinks to it", () => {
    expect(placeWindow({ x: -100, y: 0, width: 2400, height: 1400 }, [LAPTOP])).toEqual(LAPTOP);
  });

  test("a window on a screen that is gone keeps its size, and the system places it", () => {
    expect(placeWindow({ x: 2000, y: 0, width: 1280, height: 800 }, [LAPTOP])).toEqual({
      width: 1280,
      height: 800,
    });
    expect(placeWindow({ x: 2000, y: 0, width: 2400, height: 1400 }, [LAPTOP])).toEqual({
      width: 1512,
      height: 920,
    });
  });

  test("a saved place from another version is ignored", () => {
    expect(Option.isNone(decodeWindowPlace({ x: 0, y: 0, width: 800 }))).toBe(true);
    expect(Option.isNone(decodeWindowPlace("1280x800"))).toBe(true);
    expect(decodeWindowPlace({ x: 0, y: 0, width: 800, height: 600, maximized: false })).toEqual(
      Option.some({ x: 0, y: 0, width: 800, height: 600, maximized: false }),
    );
  });
});

describe("reading window.open features", () => {
  test("it reads left, top, width and height", () => {
    expect(parseWindowFeatures("popup,width=1180,height=780,left=40,top=60")).toEqual({
      x: 40,
      y: 60,
      width: 1180,
      height: 780,
    });
  });

  test("negative positions stay, and keys ignore case and spaces", () => {
    expect(parseWindowFeatures(" LEFT = -1200 , Top=-40, width=800, height=600")).toEqual({
      x: -1200,
      y: -40,
      width: 800,
      height: 600,
    });
  });

  test("invalid, fractional and non-positive sizes are ignored", () => {
    expect(parseWindowFeatures("width=abc,height=0,left=1.5,top=,size=wide")).toEqual({});
    expect(parseWindowFeatures("width=-5,height=NaN,left=Infinity,top=12.2")).toEqual({});
    expect(parseWindowFeatures("")).toEqual({});
  });
});

describe("placing a detached canvas window", () => {
  const preferred = { width: 1180, height: 780 };

  test("a stored place that is still on a screen is kept, without moving the opener", () => {
    const stored = { x: 120, y: 90, width: 900, height: 700 };

    expect(
      placeDetachedWindow({
        opener: { x: 100, y: 80, width: 800, height: 600 },
        stored,
        preferred,
        screens: [LAPTOP],
      }),
    ).toEqual({ popup: stored });
  });

  test("a stored place off every screen opens beside the opener on its screen", () => {
    const result = placeDetachedWindow({
      opener: { x: 100, y: 80, width: 700, height: 600 },
      stored: { x: 5000, y: 5000, width: 900, height: 700 },
      preferred,
      screens: [LAPTOP],
    });

    expect(result).toEqual({ popup: { x: 800, y: 80, width: 712, height: 780 } });
    expect(result.opener).toBeUndefined();
  });

  test("a missing or incomplete stored place opens beside the opener", () => {
    const opener = { x: 100, y: 80, width: 700, height: 600 };

    expect(placeDetachedWindow({ opener, preferred, screens: [LAPTOP] })).toEqual({
      popup: { x: 800, y: 80, width: 712, height: 780 },
    });
    expect(
      placeDetachedWindow({
        opener,
        stored: { width: 900, height: 700 },
        preferred,
        screens: [LAPTOP],
      }),
    ).toEqual({ popup: { x: 800, y: 80, width: 712, height: 780 } });
  });

  test("it opens to the left of the opener when the right side is too narrow", () => {
    expect(
      placeDetachedWindow({
        opener: { x: 800, y: 100, width: 700, height: 600 },
        preferred,
        screens: [LAPTOP],
      }),
    ).toEqual({ popup: { x: 0, y: 100, width: 800, height: 780 } });
  });

  test("it opens on the other display when the opener's screen has no room", () => {
    expect(
      placeDetachedWindow({
        opener: LAPTOP,
        preferred,
        screens: [LAPTOP, MONITOR],
      }),
    ).toEqual({ popup: { x: 2202, y: 18, width: 1180, height: 780 } });
  });

  test("when neither side fits, opener and canvas split the screen with no overlap", () => {
    const result = placeDetachedWindow({
      opener: { x: 100, y: 80, width: 900, height: 700 },
      preferred,
      screens: [LAPTOP],
    });

    expect(result).toEqual({
      opener: { x: 0, y: 25, width: 756, height: 920 },
      popup: { x: 756, y: 25, width: 756, height: 920 },
    });
    expect(result.opener!.x + result.opener!.width).toBeLessThanOrEqual(result.popup.x);
  });

  test("a screen too narrow for both minimum widths keeps the opener and opens the canvas at the right edge", () => {
    const screen = { x: 0, y: 0, width: 1440, height: 900 };

    const result = placeDetachedWindow({
      opener: { x: 100, y: 80, width: 900, height: 700 },
      preferred,
      screens: [screen],
      minOpener: { width: 960, height: 640 },
    });

    expect(result).toEqual({ popup: { x: 260, y: 80, width: 1180, height: 780 } });
    expect(result.opener).toBeUndefined();
  });

  test("a screen wide enough tiles without shrinking either window below its minimum", () => {
    const screen = { x: 0, y: 0, width: 1920, height: 1080 };

    const result = placeDetachedWindow({
      opener: { x: 500, y: 80, width: 900, height: 700 },
      preferred,
      screens: [screen],
      minOpener: { width: 960, height: 640 },
    });

    expect(result).toEqual({
      opener: { x: 0, y: 0, width: 960, height: 1080 },
      popup: { x: 960, y: 0, width: 960, height: 1080 },
    });
    expect(result.opener!.width).toBeGreaterThanOrEqual(960);
    expect(result.popup.width).toBeGreaterThanOrEqual(600);
  });

  test("a screen too short for the opener's minimum height does not tile it", () => {
    const screen = { x: 0, y: 0, width: 1920, height: 500 };

    const result = placeDetachedWindow({
      opener: { x: 500, y: 50, width: 900, height: 400 },
      preferred,
      screens: [screen],
      minOpener: { width: 960, height: 640 },
    });

    expect(result).toEqual({ popup: { x: 740, y: 0, width: 1180, height: 500 } });
  });

  test("an opener straddling two displays puts the canvas on the free part of the other display", () => {
    const left = { x: 0, y: 0, width: 1440, height: 900 };
    const right = { x: 1440, y: 0, width: 1920, height: 1080 };
    const opener = { x: 500, y: 100, width: 1000, height: 600 };

    const result = placeDetachedWindow({
      opener,
      preferred,
      screens: [left, right],
    });

    expect(result).toEqual({ popup: { x: 1500, y: 100, width: 1180, height: 780 } });
    expect(result.popup.x).toBeGreaterThanOrEqual(opener.x + opener.width);
    expect(result.popup.x + result.popup.width).toBeLessThanOrEqual(right.x + right.width);
  });

  test("an opener straddling a vertically stacked display below puts the canvas below it", () => {
    const top = { x: 0, y: 0, width: 1440, height: 900 };
    const bottom = { x: 0, y: 900, width: 1440, height: 900 };
    const opener = { x: 100, y: 600, width: 1000, height: 600 };

    const result = placeDetachedWindow({
      opener,
      preferred,
      screens: [top, bottom],
    });

    expect(result).toEqual({ popup: { x: 100, y: 1200, width: 1180, height: 600 } });
    expect(result.popup.y).toBeGreaterThanOrEqual(opener.y + opener.height);
    expect(result.popup.y + result.popup.height).toBeLessThanOrEqual(bottom.y + bottom.height);
  });

  test("an opener straddling a vertically stacked display above puts the canvas above it", () => {
    const bottom = { x: 0, y: 900, width: 1440, height: 900 };
    const top = { x: 0, y: 0, width: 1440, height: 900 };
    const opener = { x: 100, y: 700, width: 1000, height: 600 };

    const result = placeDetachedWindow({
      opener,
      preferred,
      screens: [bottom, top],
    });

    expect(result).toEqual({ popup: { x: 100, y: 0, width: 1180, height: 700 } });
    expect(result.popup.y + result.popup.height).toBeLessThanOrEqual(opener.y);
    expect(result.popup.y).toBeGreaterThanOrEqual(top.y);
  });

  test("a straddling opener whose nearest display has no room tiles the opener's display", () => {
    const primary = { x: 0, y: 0, width: 1920, height: 1080 };
    const narrow = { x: 1920, y: 0, width: 650, height: 900 };
    const opener = { x: 500, y: 100, width: 1500, height: 700 };

    const result = placeDetachedWindow({
      opener,
      preferred,
      screens: [primary, narrow],
    });

    expect(result.opener).toEqual({ x: 0, y: 0, width: 960, height: 1080 });
    expect(result.popup).toEqual({ x: 960, y: 0, width: 960, height: 1080 });
    expect(result.opener!.x + result.opener!.width).toBeLessThanOrEqual(result.popup.x);
    expect(result.popup.x + result.popup.width).toBeLessThanOrEqual(primary.x + primary.width);
  });

  test("a straddling opener skips a nearest display with no room for the next free display", () => {
    const primary = { x: 0, y: 0, width: 1920, height: 1080 };
    const narrow = { x: 1920, y: 0, width: 650, height: 900 };
    const wide = { x: 2570, y: 0, width: 1600, height: 900 };
    const opener = { x: 500, y: 100, width: 1500, height: 700 };

    const result = placeDetachedWindow({
      opener,
      preferred,
      screens: [primary, narrow, wide],
    });

    expect(result).toEqual({ popup: { x: 2780, y: 60, width: 1180, height: 780 } });
    expect(result.popup.x).toBeGreaterThanOrEqual(wide.x);
    expect(result.popup.x).toBeGreaterThanOrEqual(opener.x + opener.width);
  });

  test("a narrow screen keeps the opener and puts the canvas at the right edge", () => {
    const screen = { x: 0, y: 0, width: 1000, height: 800 };

    expect(
      placeDetachedWindow({
        opener: { x: 100, y: 100, width: 600, height: 500 },
        preferred,
        screens: [screen],
      }),
    ).toEqual({ popup: { x: 0, y: 20, width: 1000, height: 780 } });
  });

  test("a portrait display puts the canvas below a top opener instead of overlapping it", () => {
    const portrait = { x: 0, y: 0, width: 1080, height: 1920 };
    const opener = { x: 60, y: 0, width: 960, height: 640 };

    const result = placeDetachedWindow({
      opener,
      preferred,
      screens: [portrait],
    });

    expect(result).toEqual({ popup: { x: 0, y: 640, width: 1080, height: 780 } });
    expect(result.popup.y).toBeGreaterThanOrEqual(opener.y + opener.height);
    expect(result.popup.y + result.popup.height).toBeLessThanOrEqual(portrait.y + portrait.height);
  });

  test("a full-screen opener is left alone and the canvas still opens inside the screen", () => {
    expect(
      placeDetachedWindow({
        opener: LAPTOP,
        preferred,
        screens: [LAPTOP],
        canTileOpener: false,
      }),
    ).toEqual({ popup: { x: 332, y: 25, width: 1180, height: 780 } });
  });

  test("with no screens it opens right of the opener at its preferred size", () => {
    expect(
      placeDetachedWindow({
        opener: { x: 100, y: 80, width: 700, height: 600 },
        preferred,
        screens: [],
      }),
    ).toEqual({ popup: { x: 800, y: 80, width: 1180, height: 780 } });
  });
});
