import { Effect, Option, Ref } from "effect";
import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";

import type { NewVideoLink } from "../web/src/desktop.ts";
import { parseAppLink, parseAuthLink } from "./appLinks.ts";
import { SCHEME } from "./boardPages.ts";
import {
  NEW_VIDEO_LINK_CHANNEL,
  NEW_VIDEO_LINK_WAITING_CHANNEL,
  TAKE_NEW_VIDEO_LINK_CHANNEL,
} from "./ipc.ts";

export interface LinksHost {
  onAuthCode?: (code: string) => void;
  isFromApp: (event: IpcMainInvokeEvent) => boolean;
  bringToFront: () => void;
  window: () => BrowserWindow | undefined;
}

export interface Links {
  /** Open a link as macOS would hand it over; the dev build's menu does, as it gets none. */
  open: (url: string) => void;
}

/**
 * Opens the app from a `cutfac://new?prompt=…` link on a web page, with the prompt filled in for a
 * new video for the user to send. The prompt waits here until the board takes it, since the link
 * may start the app, or come while the first launch's steps are still up; those ask whether one
 * waits, to say so. Register before ready: macOS hands over the link that started the app as soon
 * as it can.
 */
export function handleLinks(host: LinksHost): Links {
  const waiting = Ref.makeUnsafe(Option.none<NewVideoLink>());

  const open = (url: string) => {
    const code = parseAuthLink(url);

    if (Option.isSome(code)) {
      host.bringToFront();
      host.onAuthCode?.(code.value);

      return;
    }

    Option.match(parseAppLink(url), {
      onNone: () => undefined,
      onSome: (link) => {
        Effect.runSync(Ref.set(waiting, Option.some(link)));
        host.bringToFront();
        host.window()?.webContents.send(NEW_VIDEO_LINK_CHANNEL);
      },
    });
  };

  app.on("open-url", (event, url) => {
    event.preventDefault();
    open(url);
  });

  ipcMain.handle(TAKE_NEW_VIDEO_LINK_CHANNEL, (event) =>
    host.isFromApp(event)
      ? Option.getOrUndefined(Effect.runSync(Ref.getAndSet(waiting, Option.none())))
      : undefined,
  );

  ipcMain.handle(
    NEW_VIDEO_LINK_WAITING_CHANNEL,
    (event) => host.isFromApp(event) && Option.isSome(Effect.runSync(Ref.get(waiting))),
  );

  // The packaged app's Info.plist claims the scheme; a dev build would claim it for bare Electron.
  if (app.isPackaged) app.setAsDefaultProtocolClient(SCHEME);

  return { open };
}
