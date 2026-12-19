import { shell, type WebContents } from "electron";

import { isExternalUrl, windowOpenTarget } from "./navigationRules.ts";

const STORY_CANVAS_OPTIONS = {
  minWidth: 600,
  minHeight: 480,
  webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
};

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

  contents.setWindowOpenHandler(({ url, frameName }) => {
    switch (windowOpenTarget({ url, frameName }, contents.getURL(), isAppUrl)) {
      case "story-canvas":
        return { action: "allow", overrideBrowserWindowOptions: STORY_CANVAS_OPTIONS };
      case "external":
        openExternally(url);

        return { action: "deny" };
      case "inside-app":
      case "blocked":
        return { action: "deny" };
    }
  });
  contents.on("did-create-window", (child) => {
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
  if (isExternalUrl(url)) void shell.openExternal(url);
}
