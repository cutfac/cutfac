import { describe, expect, mock, test } from "bun:test";

import { Option } from "effect";

import { originOf } from "../electron/boardPages.ts";
import { isExternalUrl, windowOpenTarget } from "../electron/navigationRules.ts";

const opened: string[] = [];

mock.module("electron", () => ({
  shell: {
    openExternal: (url: string) => {
      opened.push(url);
    },
  },
}));

const { keepInsideApp } = await import("../electron/navigation.ts");

const APP = "http://localhost:61834";

const isAppUrl = (url: string) => Option.contains(originOf(url), APP);

interface OpenRequest {
  readonly url: string;
  readonly frameName?: string;
}

interface OpenResult {
  readonly action: "allow" | "deny";
  readonly overrideBrowserWindowOptions?: unknown;
}

function windowOpener(url: string) {
  let windowOpen: ((request: OpenRequest) => OpenResult) | undefined;

  const contents = {
    backgroundThrottling: true,
    isDestroyed: () => false,
    getURL: () => url,
    setWindowOpenHandler: (handler: (request: OpenRequest) => OpenResult) => {
      windowOpen = handler;
    },
    on: () => contents,
  };

  // SAFETY: the fake implements the WebContents members keepInsideApp calls.
  keepInsideApp(contents as never, isAppUrl);

  return (request: OpenRequest): OpenResult => {
    if (windowOpen === undefined) throw new Error("no window open handler");

    return windowOpen(request);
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
    const open = windowOpener(`${APP}/#/item/a`);

    const result = open({ url: `${APP}/#/item/b` });

    expect(result.action).toBe("deny");
    expect(opened).toEqual([]);
  });

  test("an external http link opens in the browser, not in the app", () => {
    opened.length = 0;
    const open = windowOpener(`${APP}/#/item/a`);

    const result = open({ url: "https://example.com/guide" });

    expect(result.action).toBe("deny");
    expect(opened).toEqual(["https://example.com/guide"]);
  });

  test("the story canvas popup is allowed only for the board's own canvas", () => {
    opened.length = 0;
    const open = windowOpener(`${APP}/#/item/a`);

    const result = open({ url: "about:blank", frameName: "cutfac-story-canvas" });

    expect(result.action).toBe("allow");
    expect(result.overrideBrowserWindowOptions).toBeDefined();
    expect(opened).toEqual([]);

    const elsewhere = windowOpener("https://example.com/");

    expect(elsewhere({ url: "about:blank", frameName: "cutfac-story-canvas" }).action).toBe("deny");
  });
});
