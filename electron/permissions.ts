import { session, type WebContents, type WebPreferences } from "electron";

import { microphoneOnly } from "./dictation.ts";

/** What the board asks for: the clipboard for its copy buttons, and full screen for its videos. */
const PAGE_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);

export function limitPermissions(
  isApp: (url: string) => boolean,
  board: () => WebContents | undefined,
): void {
  const allowed = (permission: string, url: string) =>
    PAGE_PERMISSIONS.has(permission) && isApp(url);

  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      permission === "media"
        ? contents === board() && isApp(details.requestingUrl) && microphoneOnly(details)
        : allowed(permission, details.requestingUrl),
    ),
  );
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) =>
    permission === "media"
      ? contents === board() &&
        isApp(origin) &&
        details.isMainFrame &&
        details.mediaType === "audio"
      : allowed(permission, origin),
  );
}

/**
 * Every window's page runs sandboxed, with no Node and apart from its preload script, which reads
 * `args` from its process's arguments.
 */
export const sandboxed = (preload: string, args: string[] = []): WebPreferences => ({
  preload,
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  additionalArguments: args,
});
