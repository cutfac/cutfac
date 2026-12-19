import path from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, Fiber, Option, Queue, Ref, Schema } from "effect";
import { app, clipboard, dialog, ipcMain, Menu, nativeTheme, type BrowserWindow } from "electron";

import { describeError } from "../src/core/errors.ts";
import { Delivery } from "../src/core/schema.ts";
import type { AppCommand, EditCommand, OnboardingStep } from "../web/src/desktop.ts";
import { LOCALES, resolveLocale } from "../web/src/i18n/locale.ts";
import { closeNotifications, handleAttention } from "./attention.ts";
import { BOARD_URL, boardPage, itemPage, onboardingPage, originOf } from "./boardPages.ts";
import { registerBoardScheme, serveBoard, servePlayback } from "./boardProtocol.ts";
import {
  bringToFront,
  createBoardWindow,
  isAppUrl,
  isFromApp,
  rememberPlace,
} from "./boardWindow.ts";
import { deactivateThisMac } from "./deactivateMac.ts";
import { DEV_APP } from "./devApp.ts";
import { handleDevTools } from "./devTools.ts";
import { pickSource, showStartFailure } from "./dialogs.ts";
import { handleDictation } from "./dictationHandlers.ts";
import {
  APP_COMMAND_CHANNEL,
  EDIT_COMMAND_CHANNEL,
  FOLLOW_UP_CHANNEL,
  LICENSE_KEY_REQUEST_CHANNEL,
  LOAD_EDITORS_CHANNEL,
  SAVE_EDITORS_CHANNEL,
  OPEN_LICENSE_KEY_CHANNEL,
  PICK_PATH_CHANNEL,
  QUITTING_CHANNEL,
  REVEAL_PATH_CHANNEL,
  SET_LICENSE_KEY_CHANNEL,
  SET_FOLLOW_UP_CHANNEL,
  SET_LOCALE_CHANNEL,
  LOCALE_CHANNEL,
  START_DRAG_CHANNEL,
  DOWNLOAD_FILE_CHANNEL,
} from "./ipc.ts";
import { ANY_INPUT } from "./ipcCall.ts";
import { answer, listen } from "./ipcHandlers.ts";
import { License } from "./license.ts";
import { handleLinks } from "./links.ts";
import { menuTemplate } from "./menu.ts";
import { MESSAGES } from "./messages.ts";
import { handleOnboarding } from "./onboarding.ts";
import { limitPermissions } from "./permissions.ts";
import { guardQuit } from "./quitGuard.ts";
import {
  appState,
  boardWindow,
  devLaunch,
  forkInMain,
  readNow,
  runInMain,
  shutDownMain,
} from "./runtime.ts";
import {
  loadFollowUp,
  loadLocale,
  loadOnboarding,
  loadPage,
  loadWindowPlace,
  loadWorkspace,
  saveFollowUp,
  saveLocale,
  saveWorkspace,
  Settings,
  settingsWritten,
} from "./settings.ts";
import { boardDir, killWorkspaceServer, stopFixes } from "./sidecarRuntime.ts";
import { handleUpdates } from "./updateHandlers.ts";
import { Updates } from "./updates.ts";
import { downloadFile, dragOut, revealInWorkspace } from "./workspaceFiles.ts";
import { handleWorkspaces } from "./workspaces.ts";
import { WorkspaceServer } from "./workspaceServer.ts";

const PATH = { schema: Schema.String.check(Schema.isMaxLength(4096)), what: "path" };

const DOWNLOAD = {
  schema: Schema.Struct({ path: PATH.schema, name: Schema.String.check(Schema.isMaxLength(255)) }),
  what: "file to export",
};

const LICENSE_KEY = { schema: Schema.String.check(Schema.isMaxLength(256)), what: "license key" };

const LOCALE = { schema: Schema.Literals(LOCALES), what: "language" };

class BoardNotShown extends Schema.TaggedError<BoardNotShown>()("BoardNotShown", {
  message: Schema.String,
}) {}

const devUrl = Option.map(devLaunch, ({ url }) => url);

const preloadPath = fileURLToPath(new URL("./preload.cjs", import.meta.url));

/** The board before there is a workspace: the app's own copy, or Vite's in dev. */
const boardUrl = Option.getOrElse(devUrl, () => BOARD_URL);

const messages = () => MESSAGES[readNow(appState.locale)];

const openWorkspace = () => readNow(appState.workspace);

// The Dev Panel, for trying the app as a new user would; never in the released app.
const devTools = app.isPackaged
  ? undefined
  : handleDevTools({
      boardUrl,
      preload: preloadPath,
      window: boardWindow,
      showOnboarding: (step) => showOnboarding(step),
      activate: (workspace) => activate(workspace),
    });

// The name picks the userData folder, and with it the single-instance lock. The dev build keeps
// its own, so it runs beside the released app and the Dev Panel never resets the user's settings.
app.setName(app.isPackaged ? "Cutfac" : DEV_APP.name);

const guardWindow = Ref.makeUnsafe<(window: BrowserWindow) => void>(() => undefined);

const fromBoard = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
  isFromApp(event) &&
  event.sender === boardWindow()?.webContents &&
  event.senderFrame === event.sender.mainFrame;

function start(): void {
  registerBoardScheme();
  app.on("second-instance", bringToFront);

  // A quit under way ends the app itself, even when an update's installer closes the windows.
  app.on("window-all-closed", () => {
    if (!readNow(appState.quitting)) app.quit();
  });

  const quitReady = Ref.makeUnsafe(false);

  // Saves the settings, the first launch's step too, and has the services stop the server and all
  // else they opened, then `finish`es with nothing left to stop. Asked again meanwhile, it waits
  // for the same.
  const quit = (finish: Effect.Effect<void>) => {
    if (readNow(appState.quitting)) return;

    Effect.runSync(Ref.set(appState.quitting, true));

    // The window closes only after this, too late for its place to reach the disk.
    const window = boardWindow();

    if (window) rememberPlace(window);

    // The runtime closes during the quit, so this runs apart from it.
    const saying = Effect.runFork(sayQuitting(window));

    forkInMain(
      shutDownMain(settingsWritten).pipe(
        Effect.ensuring(Fiber.interrupt(saying)),
        Effect.andThen(Ref.set(quitReady, true)),
        Effect.andThen(finish),
      ),
    );
  };

  const stopBeforeQuit = (event: Electron.Event) => {
    if (readNow(quitReady)) return;

    event.preventDefault();
    quit(Effect.sync(() => app.quit()));
  };

  Effect.runSync(
    Ref.set(
      guardWindow,
      guardQuit({
        window: boardWindow,
        locale: () => readNow(appState.locale),
        beforeQuit: stopBeforeQuit,
      }),
    ),
  );

  // Last resort so a crash in this process never leaves the server behind.
  process.on("exit", () => {
    killWorkspaceServer();
    stopFixes();
  });
  process.on("unhandledRejection", (reason) =>
    forkInMain(Effect.logWarning("A promise failed with nothing to catch it", reason)),
  );
  process.on("SIGTERM", () => app.quit());
  process.on("SIGINT", () => app.quit());

  // `bun run desktop:dev` rebuilt the preload script, which a reload runs in the page.
  if (Option.isSome(devUrl)) {
    process.on("SIGUSR2", () => boardWindow()?.webContents.reloadIgnoringCache());
  }

  const workspaces = handleWorkspaces({ isFromApp, activate });
  const links = handleLinks({ isFromApp, bringToFront, window: boardWindow });

  const setMenu = Effect.gen(function* () {
    const updates = yield* Updates;

    const template = menuTemplate({
      messages: messages(),
      updatesEnabled: updates.enabled,
      checkForUpdates: () => forkInMain(updates.checkNow),
      requestLicenseKey,
      deactivateThisMac: () => {
        bringToFront();
        forkInMain(deactivateThisMac(messages(), boardWindow()));
      },
      openWorkspace: () => void workspaces.choose(),
      appCommand: sendAppCommand,
      editCommand: sendEditCommand,
      goBack: () => boardWindow()?.webContents.navigationHistory.goBack(),
      goForward: () => boardWindow()?.webContents.navigationHistory.goForward(),
      openDevTools: devTools?.open,
      openCopiedLink:
        devTools && (() => void clipboard.readText().then((text) => links.open(text.trim()))),
    });

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  });

  answer(LOAD_EDITORS_CHANNEL, fromBoard, PATH, (workspace) =>
    Effect.gen(function* () {
      if (!Option.contains(openWorkspace(), workspace)) return null;

      return Option.getOrNull(yield* (yield* Settings).readEditors(workspace));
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
        if (!Option.contains(openWorkspace(), workspace)) return false;
        yield* (yield* Settings).writeEditors(workspace, data);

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
  answer(DOWNLOAD_FILE_CHANNEL, isFromApp, DOWNLOAD, ({ path, name }) =>
    downloadFile(Option.getOrUndefined(openWorkspace()), boardWindow(), path, name),
  );
  answer(PICK_PATH_CHANNEL, isFromApp, ANY_INPUT, () =>
    Effect.map(pickSource(boardWindow(), messages().chooseSource), Option.getOrUndefined),
  );
  answer(SET_LICENSE_KEY_CHANNEL, isFromApp, LICENSE_KEY, (key) =>
    Effect.flatMap(License, (license) => license.setKey(key)),
  );
  listen(OPEN_LICENSE_KEY_CHANNEL, isFromApp, ANY_INPUT, () => Effect.sync(requestLicenseKey));
  listen(SET_LOCALE_CHANNEL, isFromApp, LOCALE, (next) =>
    Effect.gen(function* () {
      if (next === (yield* Ref.get(appState.locale))) return;

      yield* Ref.set(appState.locale, next);
      yield* setMenu;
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
  handleUpdates({ quit, locale: () => readNow(appState.locale) });
  handleDictation(fromBoard);
  handleAttention({
    isFromApp,
    bringToFront,
    workspace: () => readNow(appState.workspace),
    openItem,
    locale: () => readNow(appState.locale),
  });
  handleOnboarding({
    isFromApp,
    window: boardWindow,
    bringToFront,
    openWorkspace: (folder, entry) =>
      Effect.flatMap(open(folder, entry), (opened) =>
        opened
          ? Effect.void
          : Effect.fail(new BoardNotShown({ message: messages().couldNotStart })),
      ),
    locale: () => readNow(appState.locale),
    checks: devTools?.checks,
  });

  // The runtime itself may be what failed, so this says so without it. A quit closes the runtime,
  // which stops a boot still under way; that isn't a failure, and a modal box would hold the quit.
  void app
    .whenReady()
    .then(() => runInMain(boot(setMenu)))
    .catch((cause) => {
      if (readNow(appState.quitting)) return;

      dialog.showErrorBox(messages().couldNotStart, describeError(cause));
      app.quit();
    });
}

const boot = Effect.fn("main.boot")(function* (setMenu: Effect.Effect<void, never, Updates>) {
  const server = yield* WorkspaceServer;

  yield* Queue.take(server.crashes).pipe(
    Effect.flatMap(showCrash),
    Effect.forever,
    Effect.forkDetach,
  );
  limitPermissions(isAppUrl, () => boardWindow()?.webContents);
  // The board is dark only; this keeps the title bar, menus and dialogs dark with it.
  nativeTheme.themeSource = "dark";

  const locale = Option.getOrElse(yield* loadLocale, () =>
    resolveLocale(undefined, app.getPreferredSystemLanguages()),
  );

  yield* Ref.set(appState.locale, locale);
  yield* Ref.set(appState.followUp, yield* loadFollowUp);
  yield* setMenu;

  // In dev, Vite serves the board instead.
  if (Option.isNone(devUrl)) serveBoard(boardDir());
  servePlayback();

  const saved = yield* loadWorkspace;

  if (Option.isSome(saved) && (yield* activate(saved.value))) return;

  if (yield* Ref.get(appState.quitting)) return;

  // No workspace yet, or the saved one wouldn't start: the first launch, where it was left. Someone
  // who had a workspace already has been through it, so they only choose a folder.
  const step = Option.getOrElse(yield* loadOnboarding, (): OnboardingStep =>
    Option.isNone(saved) ? "welcome" : "folder",
  );

  yield* showOnboarding(step).pipe(
    Effect.catch((error) =>
      Effect.andThen(
        showStartFailure(messages().couldNotStart, error.message),
        Effect.sync(() => app.quit()),
      ),
    ),
  );
});

function sendEditCommand(command: EditCommand): void {
  boardWindow()?.webContents.send(EDIT_COMMAND_CHANNEL, command);
}

function sendAppCommand(command: AppCommand): void {
  boardWindow()?.webContents.send(APP_COMMAND_CHANNEL, command);
}

function openItem(workspace: string, id: string): void {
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
function requestLicenseKey(): void {
  bringToFront();
  forkInMain(
    Effect.flatMap(License, (license) => license.hasKey).pipe(
      Effect.map((hasKey) => boardWindow()?.webContents.send(LICENSE_KEY_REQUEST_CHANNEL, hasKey)),
    ),
  );
}

const activate = (workspace: string) =>
  open(workspace).pipe(
    Effect.catch((error) =>
      Effect.as(showStartFailure(messages().couldNotStart, describeError(error)), false),
    ),
  );

const open = Effect.fn("main.open")(
  function* (workspace: string, entry: "setup" | "editor" = "setup") {
    yield* Ref.set(appState.switching, true);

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
  },
  Effect.ensuring(Ref.set(appState.switching, false)),
);

/** Closes the workspace, if one is open, and shows the first launch on `step`. */
const showOnboarding = Effect.fn("main.showOnboarding")(function* (step: OnboardingStep) {
  yield* Effect.flatMap(WorkspaceServer, (server) => server.stop);
  yield* Ref.set(appState.workspace, Option.none());
  yield* closeNotifications();
  yield* show(boardPage(boardUrl, onboardingPage(step), app.getVersion()), "Cutfac");
});

const windowNow = Effect.gen(function* () {
  const shown = yield* Ref.get(appState.window);

  if (Option.isSome(shown)) return shown.value;

  const created = createBoardWindow(yield* loadWindowPlace, {
    preload: preloadPath,
    boardArguments: devTools?.boardArguments,
    inactive: Option.exists(devLaunch, ({ restart }) => restart),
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
  }).pipe(Effect.tapError(() => Effect.sync(() => window.show())));

  window.webContents.navigationHistory.clear();
});

/** How long a quit goes on before the board says so; one quicker than this shows nothing. */
const SAY_QUITTING_AFTER = "500 millis";

/** Has the board say the app is quitting, once the quit takes a moment, until the window closes. */
const sayQuitting = (window: BrowserWindow | undefined) =>
  Effect.delay(
    Effect.sync(() => {
      if (window !== undefined && !window.isDestroyed()) window.webContents.send(QUITTING_CHANNEL);
    }),
    SAY_QUITTING_AFTER,
  );

const showCrash = (message: string) =>
  Effect.promise(() =>
    dialog.showMessageBox({ type: "error", message: messages().serverStopped, detail: message }),
  ).pipe(Effect.andThen(Effect.sync(() => app.quit())));

if (!app.requestSingleInstanceLock()) app.quit();
else start();
