import { beforeEach, describe, expect, mock, test } from "bun:test";

import { Effect, Option } from "effect";

import { originOf } from "../electron/boardPages.ts";
import { isExternalUrl, windowOpenTarget } from "../electron/navigationRules.ts";
import type { Rect } from "../electron/windowPlace.ts";

const opened: string[] = [];

interface OpenRequest {
  readonly url: string;
  readonly frameName?: string;
  readonly features?: string;
}

interface OpenResult {
  readonly action: "allow" | "deny";
  readonly overrideBrowserWindowOptions?: {
    readonly minWidth?: number;
    readonly minHeight?: number;
    readonly webPreferences?: unknown;
    readonly x?: number;
    readonly y?: number;
    readonly width?: number;
    readonly height?: number;
  };
}

interface FakeChild {
  readonly once: () => void;
  readonly webContents: {
    readonly getURL: () => string;
    readonly on: () => void;
    readonly setWindowOpenHandler: () => void;
  };
}

interface FakeContents {
  readonly backgroundThrottling: boolean;
  readonly isDestroyed: () => boolean;
  readonly getURL: () => string;
  readonly setWindowOpenHandler: (handler: (request: OpenRequest) => OpenResult) => void;
  readonly on: (event: string, listener: (child: FakeChild) => void) => FakeContents;
}

interface FakeOpener {
  bounds: Rect;
  fullScreen: boolean;
  maximized: boolean;
  destroyed: boolean;
  minimumSize: readonly [number, number];
  readonly setBoundsCalls: Rect[];
  getBounds: () => Rect;
  getMinimumSize: () => readonly [number, number];
  isFullScreen: () => boolean;
  isMaximized: () => boolean;
  isDestroyed: () => boolean;
  unmaximize: () => void;
  setBounds: (bounds: Rect) => void;
}

function fakeOpener(bounds: Rect = { x: 100, y: 80, width: 700, height: 600 }): FakeOpener {
  const opener: FakeOpener = {
    bounds,
    fullScreen: false,
    maximized: false,
    destroyed: false,
    minimumSize: [960, 640],
    setBoundsCalls: [],
    getBounds: () => opener.bounds,
    getMinimumSize: () => opener.minimumSize,
    isFullScreen: () => opener.fullScreen,
    isMaximized: () => opener.maximized,
    isDestroyed: () => opener.destroyed,
    unmaximize: () => {
      opener.maximized = false;
    },
    setBounds: (next: Rect) => {
      opener.setBoundsCalls.push(next);
      opener.bounds = next;
    },
  };

  return opener;
}

const DEFAULT_DISPLAY = { workArea: { x: 0, y: 25, width: 1440, height: 875 } };

const openers = new Map<FakeContents, FakeOpener>();

let displays = [DEFAULT_DISPLAY];

let pending: Array<Promise<unknown>> = [];

const settle = async () => {
  await Promise.all(pending);
  pending = [];
};

beforeEach(() => {
  displays = [DEFAULT_DISPLAY];
  openers.clear();
  pending = [];
});

mock.module("../electron/runtime.ts", () => ({
  runNow: (effect: Effect.Effect<void, never, never>) => {
    Effect.runSync(effect);
  },
  forkInMain: (effect: Effect.Effect<unknown, never, never>) => {
    pending.push(Effect.runPromise(effect));
  },
}));

mock.module("electron", () => ({
  BrowserWindow: {
    fromWebContents: (contents: FakeContents) => openers.get(contents),
  },
  screen: {
    getAllDisplays: () => displays,
  },
  shell: {
    openExternal: (url: string) => {
      opened.push(url);

      return Promise.resolve();
    },
  },
}));

const { keepInsideApp } = await import("../electron/navigation.ts");

const APP = "http://localhost:61834";

const isAppUrl = (url: string) => Option.contains(originOf(url), APP);

const fakeChild = (): FakeChild => ({
  once: () => {},
  webContents: {
    getURL: () => "about:blank",
    on: () => {},
    setWindowOpenHandler: () => {},
  },
});

function windowOpener(url: string, opener?: FakeOpener) {
  let windowOpen: ((request: OpenRequest) => OpenResult) | undefined;
  let created: ((child: FakeChild) => void) | undefined;

  const contents: FakeContents = {
    backgroundThrottling: true,
    isDestroyed: () => false,
    getURL: () => url,
    setWindowOpenHandler: (handler: (request: OpenRequest) => OpenResult) => {
      windowOpen = handler;
    },
    on: (event: string, listener: (child: FakeChild) => void) => {
      if (event === "did-create-window") created = listener;

      return contents;
    },
  };

  if (opener !== undefined) openers.set(contents, opener);

  // SAFETY: the fake implements the WebContents members keepInsideApp calls.
  keepInsideApp(contents as never, isAppUrl);

  return {
    open: (request: OpenRequest): OpenResult => {
      if (windowOpen === undefined) throw new Error("no window open handler");

      return windowOpen(request);
    },
    createWindow: (child = fakeChild()) => {
      if (created === undefined) throw new Error("no did-create-window handler");

      created(child);
    },
  };
}

const target = (url: string, frameName?: string, opener = `${APP}/#/item/a`) =>
  windowOpenTarget({ url, frameName }, opener, isAppUrl);

describe("where a new window may go", () => {
  test("board links stay in the app, web links open in the browser, other schemes are dropped", () => {
    expect(target(`${APP}/#/item/b`)).toBe("inside-app");
    expect(target(`${APP}/?v=0.4.23&playback=abc#/item/b`)).toBe("inside-app");
    expect(target("https://example.com/guide")).toBe("external");
    expect(target("http://example.com/")).toBe("external");
    expect(target("mailto:hi@example.com")).toBe("blocked");
    expect(target("file:///etc/hosts")).toBe("blocked");
    expect(target("javascript:alert(1)")).toBe("blocked");
    expect(target("about:blank")).toBe("blocked");
    expect(isExternalUrl("https://example.com")).toBe(true);
    expect(isExternalUrl(`${APP}/`)).toBe(true);
    expect(isExternalUrl("file:///etc/hosts")).toBe(false);
  });

  test("the story canvas popup is only the board's own named about:blank window", () => {
    expect(target("about:blank", "cutfac-story-canvas")).toBe("story-canvas");
    expect(target("about:blank", "cutfac-story-canvas", "https://example.com/")).toBe("blocked");
    expect(target("about:blank", "other")).toBe("blocked");
    expect(target(`${APP}/#/item/a`, "cutfac-story-canvas")).toBe("inside-app");
  });
});

describe("new windows from the board", () => {
  test("a link into the board never opens the system browser", () => {
    opened.length = 0;
    const { open } = windowOpener(`${APP}/#/item/a`);

    const result = open({ url: `${APP}/#/item/b` });

    expect(result.action).toBe("deny");
    expect(opened).toEqual([]);
  });

  test("an external http link opens in the browser, not in the app", async () => {
    opened.length = 0;
    const { open } = windowOpener(`${APP}/#/item/a`);

    const result = open({ url: "https://example.com/guide" });

    expect(result.action).toBe("deny");
    await settle();
    expect(opened).toEqual(["https://example.com/guide"]);
  });

  test("the story canvas popup is allowed only for the board's own canvas", () => {
    opened.length = 0;
    const { open } = windowOpener(`${APP}/#/item/a`);

    const result = open({ url: "about:blank", frameName: "cutfac-story-canvas" });

    expect(result.action).toBe("allow");
    expect(result.overrideBrowserWindowOptions).toBeDefined();
    expect(opened).toEqual([]);

    const elsewhere = windowOpener("https://example.com/");

    expect(elsewhere.open({ url: "about:blank", frameName: "cutfac-story-canvas" }).action).toBe(
      "deny",
    );
  });
});

describe("placing the story canvas window", () => {
  const screen = { x: 0, y: 0, width: 1440, height: 900 };
  const wide = { x: 0, y: 0, width: 1920, height: 1080 };

  test("a wide screen tiles opener and canvas side by side within both minimum widths", () => {
    displays = [{ workArea: wide }];
    const opener = fakeOpener({ x: 500, y: 80, width: 900, height: 700 });
    opener.maximized = true;
    const { open, createWindow } = windowOpener(`${APP}/#/item/a`, opener);

    const result = open({
      url: "about:blank",
      frameName: "cutfac-story-canvas",
      features: "popup,width=1180,height=780",
    });

    expect(result).toEqual({
      action: "allow",
      overrideBrowserWindowOptions: {
        minWidth: 600,
        minHeight: 480,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        x: 960,
        y: 0,
        width: 960,
        height: 1080,
      },
    });

    createWindow();
    expect(opener.maximized).toBe(false);
    expect(opener.setBoundsCalls).toEqual([{ x: 0, y: 0, width: 960, height: 1080 }]);
  });

  test("a screen too narrow for the opener's 960px minimum does not shrink the opener", () => {
    displays = [{ workArea: screen }];
    const opener = fakeOpener({ x: 100, y: 80, width: 900, height: 700 });
    const { open, createWindow } = windowOpener(`${APP}/#/item/a`, opener);

    const result = open({
      url: "about:blank",
      frameName: "cutfac-story-canvas",
      features: "popup,width=1180,height=780",
    });

    expect(result.overrideBrowserWindowOptions).toMatchObject({
      x: 260,
      y: 80,
      width: 1180,
      height: 780,
    });

    createWindow();
    expect(opener.setBoundsCalls).toEqual([]);
    expect(opener.bounds).toEqual({ x: 100, y: 80, width: 900, height: 700 });
  });

  test("stored on-screen bounds are respected without moving the opener", () => {
    displays = [{ workArea: screen }];
    const opener = fakeOpener({ x: 100, y: 80, width: 700, height: 600 });
    const { open, createWindow } = windowOpener(`${APP}/#/item/a`, opener);

    const result = open({
      url: "about:blank",
      frameName: "cutfac-story-canvas",
      features: "popup,width=800,height=600,left=200,top=150",
    });

    expect(result.overrideBrowserWindowOptions).toMatchObject({
      x: 200,
      y: 150,
      width: 800,
      height: 600,
    });

    createWindow();
    expect(opener.setBoundsCalls).toEqual([]);
    expect(opener.bounds).toEqual({ x: 100, y: 80, width: 700, height: 600 });
  });

  test("stored bounds off every screen are re-placed beside the opener on the active display", () => {
    displays = [{ workArea: screen }];
    const opener = fakeOpener({ x: 100, y: 80, width: 700, height: 600 });
    const { open, createWindow } = windowOpener(`${APP}/#/item/a`, opener);

    const result = open({
      url: "about:blank",
      frameName: "cutfac-story-canvas",
      features: "popup,width=800,height=600,left=5000,top=5000",
    });

    expect(result.overrideBrowserWindowOptions).toMatchObject({
      x: 800,
      y: 80,
      width: 640,
      height: 600,
    });

    createWindow();
    expect(opener.setBoundsCalls).toEqual([]);
  });
});
