import path from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, Option, Ref, Schema } from "effect";
import { app, type BrowserWindow } from "electron";

import { describeError } from "../src/core/errors.ts";
import type { AppCommand, EditCommand, OnboardingStep } from "../web/src/desktop.ts";
import { closeNotifications } from "./attention.ts";
import { changingWorkspace } from "./boardDocument.ts";
import { BOARD_URL, boardPage, itemPage, onboardingPage, originOf } from "./boardPages.ts";
import { bringToFront, createBoardWindow, isAppUrl, isBackgroundLaunch } from "./boardWindow.ts";
import { handleDevTools } from "./devTools.ts";
import { showStartFailure } from "./dialogs.ts";
import { APP_COMMAND_CHANNEL, EDIT_COMMAND_CHANNEL, LICENSE_KEY_REQUEST_CHANNEL } from "./ipc.ts";
import { License } from "./license.ts";
import { MESSAGES } from "./messages.ts";
import { appState, boardWindow, devLaunch, forkInMain, readNow } from "./runtime.ts";
import { loadPage, loadWindowPlace, saveWorkspace } from "./settings.ts";
import { WorkspaceServer } from "./workspaceServer.ts";

export const devUrl = Option.map(devLaunch, ({ url }) => url);

const backgroundLaunch = isBackgroundLaunch(process.argv);

const inactive = Option.exists(devLaunch, ({ restart }) => restart) || backgroundLaunch;

const preloadPath = fileURLToPath(new URL("./preload.cjs", import.meta.url));

/** The board before there is a workspace: the app's own copy, or Vite's in dev. */
const boardUrl = Option.getOrElse(devUrl, () => BOARD_URL);

const messages = () => MESSAGES[readNow(appState.locale)];

class BoardNotShown extends Schema.TaggedError<BoardNotShown>()("BoardNotShown", {
  message: Schema.String,
}) {}

export { BoardNotShown };

const guardWindow = Ref.makeUnsafe<(window: BrowserWindow) => void>(() => undefined);

export const setWindowGuard = (guard: (window: BrowserWindow) => void) =>
  Effect.runSync(Ref.set(guardWindow, guard));

const windowNow = Effect.gen(function* () {
  const shown = yield* Ref.get(appState.window);

  if (Option.isSome(shown)) return shown.value;

  const created = createBoardWindow(yield* loadWindowPlace, {
    preload: preloadPath,
    boardArguments: devTools?.boardArguments,
    inactive,
    guard: readNow(guardWindow),
  });

  yield* Ref.set(appState.window, Option.some(created));

  return created;
});

const show = Effect.fn("main.show")(function* (url: string, title: string) {
  yield* Ref.set(
    appState.origin,
    Option.getOrElse(originOf(url), () => ""),
  );

  const window = yield* windowNow;

  window.setTitle(title);

  yield* Effect.tryPromise({
    try: () => window.loadURL(url),
    catch: (cause) =>
      new BoardNotShown({ message: `Could not load ${url}: ${describeError(cause)}` }),
  }).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        if (inactive) window.showInactive();
        else window.show();
      }),
    ),
  );

  window.webContents.navigationHistory.clear();
});

export const open = Effect.fn("main.open")(function* (
  workspace: string,
  entry: "setup" | "editor" = "setup",
) {
  const served = yield* Effect.flatMap(WorkspaceServer, (server) => server.serve(workspace));

  if (Option.isNone(served)) return false;

  yield* Ref.set(appState.workspace, Option.some(workspace));
  yield* closeNotifications();
  yield* saveWorkspace(workspace, entry);

  const page =
    entry === "editor" ? "#/new/skip" : Option.getOrElse(yield* loadPage(workspace), () => "");

  const origin = Option.getOrElse(devUrl, () => served.value.url);

  yield* show(
    boardPage(origin, page, app.getVersion(), served.value.playbackId),
    path.basename(workspace),
  );

  return true;
}, changingWorkspace);

/** Closes the workspace, if one is open, and shows the first launch on `step`. */
export const showOnboarding = Effect.fn("main.showOnboarding")(function* (step: OnboardingStep) {
  yield* Effect.flatMap(WorkspaceServer, (server) => server.stop);
  yield* Ref.set(appState.workspace, Option.none());
  yield* closeNotifications();
  yield* show(boardPage(boardUrl, onboardingPage(step), app.getVersion()), "Cutfac");
}, changingWorkspace);

export const activate = (workspace: string) =>
  open(workspace).pipe(
    Effect.catch((error) =>
      Effect.as(showStartFailure(messages().couldNotStart, describeError(error)), false),
    ),
  );

// The Dev Panel, for trying the app as a new user would; never in the released app.
export const devTools = app.isPackaged
  ? undefined
  : handleDevTools({
      boardUrl,
      preload: preloadPath,
      window: boardWindow,
      showOnboarding: (step) => showOnboarding(step),
      activate: (workspace) => activate(workspace),
    });

export function sendEditCommand(command: EditCommand): void {
  boardWindow()?.webContents.send(EDIT_COMMAND_CHANNEL, command);
}

export function sendAppCommand(command: AppCommand): void {
  boardWindow()?.webContents.send(APP_COMMAND_CHANNEL, command);
}

export function openItem(workspace: string, id: string): void {
  forkInMain(openNotificationItem(workspace, id));
}

const openNotificationItem = Effect.fn("main.openNotificationItem")(function* (
  workspace: string,
  id: string,
) {
  const window = boardWindow();

  if (window === undefined || window.isDestroyed()) {
    return yield* Effect.logDebug("No board window to open the notification's video in");
  }

  const current = window.webContents.getURL();
  const open = yield* Ref.get(appState.workspace);
  const switching = yield* Ref.get(appState.switching);

  if (!Option.contains(open, workspace) || switching || current === "" || !isAppUrl(current)) {
    return yield* Effect.logWarning("Ignored a notification from another workspace or page", {
      workspace,
      open: Option.getOrNull(open),
      switching,
      current,
    });
  }

  const page = itemPage(current, id);

  if (Option.isNone(page)) {
    return yield* Effect.logDebug("The notification's video page is already shown", { id });
  }

  yield* Effect.tryPromise(() => window.webContents.loadURL(page.value)).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Could not open the notification's video", { id, cause }),
    ),
  );
});

/** Has the board ask for a license key; Electron has no text field dialog of its own. */
export function requestLicenseKey(): void {
  bringToFront();
  forkInMain(
    Effect.flatMap(License, (license) => license.hasKey).pipe(
      Effect.map((hasKey) => boardWindow()?.webContents.send(LICENSE_KEY_REQUEST_CHANNEL, hasKey)),
    ),
  );
}
