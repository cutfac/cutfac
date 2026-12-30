import { Effect, Option, Ref, Schema } from "effect";
import { ipcMain } from "electron";

import { Delivery } from "../src/core/schema.ts";
import { LOCALES } from "../web/src/i18n/locale.ts";
import { Account } from "./account.ts";
import { isFromApp } from "./boardWindow.ts";
import { pickSource } from "./dialogs.ts";
import { Downloads } from "./downloads.ts";
import {
  ACCOUNT_GET_CHANNEL,
  ACCOUNT_SIGN_IN_CHANNEL,
  ACCOUNT_REFRESH_CHANNEL,
  ACCOUNT_SIGN_OUT_CHANNEL,
  CANCEL_DOWNLOAD_CHANNEL,
  CHOOSE_DOWNLOAD_CHANNEL,
  DOWNLOAD_FILE_CHANNEL,
  REVEAL_DOWNLOAD_CHANNEL,
  FOLLOW_UP_CHANNEL,
  LOAD_EDITORS_CHANNEL,
  LOCALE_CHANNEL,
  OPEN_LICENSE_KEY_CHANNEL,
  PICK_PATH_CHANNEL,
  REVEAL_PATH_CHANNEL,
  SAVE_EDITORS_CHANNEL,
  SET_FOLLOW_UP_CHANNEL,
  SET_LICENSE_KEY_CHANNEL,
  SET_LOCALE_CHANNEL,
  START_DRAG_CHANNEL,
} from "./ipc.ts";
import { ANY_INPUT } from "./ipcCall.ts";
import { answer, listen } from "./ipcHandlers.ts";
import { License } from "./license.ts";
import { MESSAGES } from "./messages.ts";
import { appState, boardWindow, readNow } from "./runtime.ts";
import { saveFollowUp, saveLocale, Settings } from "./settings.ts";
import type { Updates } from "./updates.ts";
import { dragOut, revealInWorkspace } from "./workspaceFiles.ts";
import { openWorkspaceFor } from "./workspacePath.ts";

const PATH = { schema: Schema.String.check(Schema.isMaxLength(4096)), what: "path" };

const TOKEN = { schema: Schema.String.check(Schema.isUUID(4)), what: "download token" };

const NAME = { schema: Schema.String.check(Schema.isMaxLength(255)), what: "file name" };

const DOWNLOAD = {
  schema: Schema.Struct({ path: PATH.schema, token: TOKEN.schema }),
  what: "file to export",
};

const LICENSE_KEY = { schema: Schema.String.check(Schema.isMaxLength(256)), what: "license key" };

const LOCALE = { schema: Schema.Literals(LOCALES), what: "language" };

/** A call the board's own page made, not another page or frame that shares its sender. */
export const fromBoard = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
  isFromApp(event) &&
  event.sender === boardWindow()?.webContents &&
  event.senderFrame === event.sender.mainFrame;

export interface AppIpcHost {
  readonly setMenu: Effect.Effect<void, never, Updates>;
  readonly requestLicenseKey: () => void;
}

/** Answers the board's calls that belong to the app's settings, files and license. */
export function registerAppIpc(host: AppIpcHost): void {
  const openWorkspace = () => readNow(appState.workspace);
  const messages = () => MESSAGES[readNow(appState.locale)];

  answer(LOAD_EDITORS_CHANNEL, fromBoard, PATH, (workspace) =>
    Effect.gen(function* () {
      const open = yield* openWorkspaceFor(openWorkspace(), workspace);

      if (Option.isNone(open)) return null;

      return Option.getOrNull(yield* (yield* Settings).readEditors(open.value));
    }),
  );

  answer(
    SAVE_EDITORS_CHANNEL,
    fromBoard,
    {
      schema: Schema.Struct({
        workspace: PATH.schema,
        data: Schema.String.check(Schema.isMaxLength(2 * 1024 * 1024)),
      }),
      what: "editor state",
    },
    ({ workspace, data }) =>
      Effect.gen(function* () {
        const open = yield* openWorkspaceFor(openWorkspace(), workspace);

        if (Option.isNone(open)) return false;

        yield* (yield* Settings).writeEditors(open.value, data);

        return true;
      }),
  );

  answer(REVEAL_PATH_CHANNEL, isFromApp, PATH, (target) =>
    revealInWorkspace(Option.getOrUndefined(openWorkspace()), target),
  );
  // A file gone since the board showed it just doesn't drag.
  listen(START_DRAG_CHANNEL, isFromApp, PATH, (target, event) =>
    Effect.ignore(dragOut(Option.getOrUndefined(openWorkspace()), event.sender, target)),
  );
  answer(CHOOSE_DOWNLOAD_CHANNEL, fromBoard, NAME, (name, event) =>
    Downloads.use((downloads) => downloads.choose(event.sender.id, name)),
  );
  answer(DOWNLOAD_FILE_CHANNEL, fromBoard, DOWNLOAD, ({ path, token }, event) =>
    Downloads.use((downloads) => downloads.copy(event.sender.id, token, path)),
  );
  answer(CANCEL_DOWNLOAD_CHANNEL, fromBoard, TOKEN, (token, event) =>
    Downloads.use((downloads) => downloads.cancel(event.sender.id, token)),
  );
  answer(REVEAL_DOWNLOAD_CHANNEL, fromBoard, TOKEN, (token, event) =>
    Downloads.use((downloads) => downloads.reveal(event.sender.id, token)),
  );
  answer(PICK_PATH_CHANNEL, isFromApp, ANY_INPUT, () =>
    Effect.map(pickSource(boardWindow(), messages().chooseSource), Option.getOrUndefined),
  );
  const empty = { schema: Schema.Undefined, what: "input" };
  answer(ACCOUNT_GET_CHANNEL, fromBoard, empty, () => Account.use((account) => account.get));
  answer(ACCOUNT_SIGN_IN_CHANNEL, fromBoard, empty, () => Account.use((account) => account.signIn));
  answer(ACCOUNT_REFRESH_CHANNEL, fromBoard, empty, () =>
    Account.use((account) => account.refresh),
  );
  answer(ACCOUNT_SIGN_OUT_CHANNEL, fromBoard, empty, () =>
    Account.use((account) => account.signOut),
  );
  answer(SET_LICENSE_KEY_CHANNEL, isFromApp, LICENSE_KEY, (key) =>
    Effect.flatMap(License, (license) => license.setKey(key)),
  );
  listen(OPEN_LICENSE_KEY_CHANNEL, isFromApp, ANY_INPUT, () => Effect.sync(host.requestLicenseKey));
  listen(SET_LOCALE_CHANNEL, isFromApp, LOCALE, (next) =>
    Effect.gen(function* () {
      if (next === (yield* Ref.get(appState.locale))) return;

      yield* Ref.set(appState.locale, next);
      yield* host.setMenu;
      yield* Effect.ignore(saveLocale(next));
    }),
  );
  // A synchronous call holds the page until it has a return value, so every call gets one.
  ipcMain.on(LOCALE_CHANNEL, (event) => {
    event.returnValue = isFromApp(event) ? readNow(appState.locale) : null;
  });
  ipcMain.on(FOLLOW_UP_CHANNEL, (event) => {
    event.returnValue = isFromApp(event) ? readNow(appState.followUp) : null;
  });
  answer(SET_FOLLOW_UP_CHANNEL, isFromApp, { schema: Delivery, what: "follow-up mode" }, (next) =>
    Effect.andThen(saveFollowUp(next), Ref.set(appState.followUp, next)),
  );
}
