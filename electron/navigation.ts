import { Effect, Option, Ref } from "effect";
import {
  BrowserWindow,
  screen,
  shell,
  type WebContents,
  type WindowOpenHandlerResponse,
} from "electron";

import { isExternalUrl, windowOpenTarget } from "./navigationRules.ts";
import { forkInMain, runNow } from "./runtime.ts";
import { parseWindowFeatures, placeDetachedWindow, type Rect } from "./windowPlace.ts";

const STORY_CANVAS_OPTIONS = {
  minWidth: 600,
  minHeight: 480,
  webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
};

const openInBrowser = (url: string) =>
  isExternalUrl(url)
    ? Effect.ignore(Effect.tryPromise(() => shell.openExternal(url)))
    : Effect.void;

const settleOpener = (contents: WebContents, pending: Ref.Ref<Option.Option<Rect>>) =>
  Effect.gen(function* () {
    const opener = Option.fromNullishOr(BrowserWindow?.fromWebContents?.(contents));
    const bounds = yield* Ref.getAndSet(pending, Option.none());

    if (Option.isSome(bounds) && Option.isSome(opener)) {
      const window = opener.value;

      if (!window.isDestroyed()) {
        if (window.isMaximized?.()) window.unmaximize();
        window.setBounds(bounds.value);
      }
    }
  });

/**
 * Keeps a window on the app: page-initiated navigation (links, redirects, new windows) may not leave
 * the board's origin, and web links open in the browser instead.
 */
export function keepInsideApp(contents: WebContents, isAppUrl: (url: string) => boolean): void {
  const stay = (event: { url: string; preventDefault: () => void }) => {
    if (isAppUrl(event.url)) return;

    event.preventDefault();
    openExternally(event.url);
  };

  const pendingOpener = Ref.makeUnsafe(Option.none<Rect>());

  const storyCanvas = (features: string): WindowOpenHandlerResponse => {
    const opener = BrowserWindow?.fromWebContents?.(contents);
    const displays = screen?.getAllDisplays?.();

    if (!opener || displays === undefined)
      return { action: "allow", overrideBrowserWindowOptions: STORY_CANVAS_OPTIONS };

    const parsed = parseWindowFeatures(features ?? "");
    const minimum = opener.getMinimumSize?.();
    const minWidth = minimum?.[0] ?? 0;
    const minHeight = minimum?.[1] ?? 0;

    const placement = placeDetachedWindow({
      opener: opener.getBounds(),
      stored: parsed,
      preferred: { width: parsed.width ?? 1180, height: parsed.height ?? 780 },
      screens: displays.map((display) => display.workArea),
      minPopup: { width: STORY_CANVAS_OPTIONS.minWidth, height: STORY_CANVAS_OPTIONS.minHeight },
      minOpener: {
        width: minWidth > 0 ? minWidth : 600,
        height: minHeight > 0 ? minHeight : 480,
      },
      canTileOpener: !(opener.isFullScreen?.() ?? false),
    });

    runNow(Ref.set(pendingOpener, Option.fromNullishOr(placement.opener)));

    return {
      action: "allow",
      overrideBrowserWindowOptions: { ...STORY_CANVAS_OPTIONS, ...placement.popup },
    };
  };

  contents.setWindowOpenHandler(({ url, frameName, features }) => {
    switch (windowOpenTarget({ url, frameName }, contents.getURL(), isAppUrl)) {
      case "story-canvas":
        return storyCanvas(features);
      case "external":
        openExternally(url);

        return { action: "deny" };
      case "inside-app":
      case "blocked":
        return { action: "deny" };
    }
  });
  contents.on("did-create-window", (child) => {
    runNow(settleOpener(contents, pendingOpener));

    // The opener still runs the canvas clock when the canvas covers its window.
    const throttle = contents.backgroundThrottling;
    contents.backgroundThrottling = false;
    child.once("closed", () => {
      if (!contents.isDestroyed()) contents.backgroundThrottling = throttle;
    });

    const page = child.webContents;
    page.on("will-navigate", (event) => event.preventDefault());
    page.on("will-redirect", (event) => event.preventDefault());
    page.setWindowOpenHandler(({ url, frameName }) => {
      if (windowOpenTarget({ url, frameName }, page.getURL(), isAppUrl) === "external")
        openExternally(url);

      return { action: "deny" };
    });
  });
  contents.on("will-navigate", stay);
  contents.on("will-redirect", stay);
}

/** Keeps a window of the app's own on the page it loaded: no navigation and no new windows. */
export function lockNavigation(contents: WebContents): void {
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
}

function openExternally(url: string): void {
  if (isExternalUrl(url)) forkInMain(openInBrowser(url));
}
