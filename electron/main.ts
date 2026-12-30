import path from "node:path";

import { Effect, Fiber, Option, Queue, Ref, Schema } from "effect";
import { app, BrowserWindow, clipboard, dialog, Menu, nativeTheme, session } from "electron";

import { describeError } from "../src/core/errors.ts";
import { ControlState } from "../src/desktopControlProtocol.ts";
import type { OnboardingStep } from "../web/src/desktop.ts";
import { resolveLocale } from "../web/src/i18n/locale.ts";
import { Account } from "./account.ts";
import { fromBoard, registerAppIpc } from "./appIpc.ts";
import {
  BoardNotShown,
  activate,
  devTools,
  devUrl,
  open,
  openItem,
  requestLicenseKey,
  sendAppCommand,
  sendEditCommand,
  setWindowGuard,
  showOnboarding,
} from "./appWindow.ts";
import { handleAttention } from "./attention.ts";
import { registerBoardScheme, serveBoard, servePlayback } from "./boardProtocol.ts";
import {
  bringToFront,
  isAppUrl,
  isBackgroundLaunch,
  isFromApp,
  rememberPlace,
} from "./boardWindow.ts";
import {
  handleConnections,
  handleExternalAccess,
  refreshConnections,
} from "./connectionHandlers.ts";
import { acknowledgeShow, reportState, replayPresence } from "./controlHost.ts";
import { deactivateThisMac } from "./deactivateMac.ts";
import { DEV_APP } from "./devApp.ts";
import { DEV_ENV, isolatedData } from "./devEnv.ts";
import { showStartFailure } from "./dialogs.ts";
import { handleDictation } from "./dictationHandlers.ts";
import { isGpuWindow } from "./gpuRenderer.ts";
import {
  CONTROL_DELIVERED_CHANNEL,
  CONTROL_STATE_CHANNEL,
  QUITTING_CHANNEL,
  REQUEST_PRESENCE_CHANNEL,
} from "./ipc.ts";
import { listen } from "./ipcHandlers.ts";
import { handleLinks } from "./links.ts";
import { menuTemplate } from "./menu.ts";
import { MESSAGES } from "./messages.ts";
import { handleOnboarding } from "./onboarding.ts";
import { limitPermissions } from "./permissions.ts";
import { guardQuit } from "./quitGuard.ts";
import { appState, boardWindow, forkInMain, readNow, runInMain, shutDownMain } from "./runtime.ts";
import {
  loadFollowUp,
  loadLocale,
  loadOnboarding,
  loadWorkspace,
  settingsWritten,
} from "./settings.ts";
import { boardDir, killWorkspaceServer, stopFixes } from "./sidecarRuntime.ts";
import { handleUpdates } from "./updateHandlers.ts";
import { Updates } from "./updates.ts";
import { handleWorkspaces } from "./workspaces.ts";
import { WorkspaceServer } from "./workspaceServer.ts";

const messages = () => MESSAGES[readNow(appState.locale)];

// The name picks the userData folder, and with it the single-instance lock. The dev build keeps
// its own, so it runs beside the released app and the Dev Panel never resets the user's settings.
app.setName(app.isPackaged ? "Cutfac" : DEV_APP.name);

const devHome = app.isPackaged ? undefined : process.env[DEV_ENV.home];

if (devHome !== undefined) {
  if (!path.isAbsolute(devHome)) throw new Error(`${DEV_ENV.home} must be absolute`);
  process.env["HOME"] = devHome;
  app.setPath("home", devHome);
  app.setPath("userData", isolatedData(devHome));
  app.setPath("sessionData", isolatedData(devHome));
  app.setPath("videos", path.join(devHome, "Movies"));
  app.setPath("downloads", path.join(devHome, "Downloads"));
  app.setAppLogsPath(path.join(devHome, "Library", "Logs", DEV_APP.name));
}

function start(): void {
  registerBoardScheme();
  app.on("activate", () => {
    bringToFront();
  });
  app.on("second-instance", (_event, argv) => {
    if (!isBackgroundLaunch(argv)) bringToFront();
  });

  // A quit under way ends the app itself, even when an update's installer closes the windows.
  app.on("window-all-closed", () => {
    if (!readNow(appState.quitting) && !readNow(appState.discardingWindow)) app.quit();
  });

  // Electron counts hidden renderers too. Let the board's closed handlers run before checking
  // whether only a renderer remains; the Dev Panel still keeps the app open.
  const quitIfOnlyRenderer = Effect.gen(function* () {
    yield* Effect.yieldNow;

    if (yield* Ref.get(appState.quitting)) return;

    if (yield* Ref.get(appState.discardingWindow)) return;

    const remaining = BrowserWindow.getAllWindows();

    if (remaining.length > 0 && remaining.every(isGpuWindow)) app.quit();
  });

  app.on("browser-window-created", (_event, window) => {
    if (window.webContents.session !== session.defaultSession) return;
    window.once("closed", () => {
      if (!readNow(appState.quitting) && !readNow(appState.discardingWindow)) {
        forkInMain(quitIfOnlyRenderer);
      }
    });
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

  setWindowGuard(
    guardQuit({
      window: boardWindow,
      locale: () => readNow(appState.locale),
      beforeQuit: stopBeforeQuit,
    }),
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

  const links = handleLinks({
    isFromApp,
    bringToFront,
    window: boardWindow,
    onAuthCode: (code) =>
      void app.whenReady().then(() => {
        if (!readNow(appState.quitting)) {
          forkInMain(Effect.flatMap(Account, (account) => account.exchangeCode(code)));
        }
      }),
  });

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

  registerAppIpc({ setMenu, requestLicenseKey });
  handleConnections();
  handleExternalAccess();
  listen(
    CONTROL_DELIVERED_CHANNEL,
    fromBoard,
    { schema: Schema.String.check(Schema.isUUID(4)), what: "show acknowledgement" },
    (token, event) => acknowledgeShow(event.senderFrame, token),
  );
  listen(
    CONTROL_STATE_CHANNEL,
    fromBoard,
    { schema: ControlState, what: "board state" },
    (state, event) => reportState(event.senderFrame, state),
  );
  listen(
    REQUEST_PRESENCE_CHANNEL,
    fromBoard,
    { schema: Schema.Undefined, what: "input" },
    () => replayPresence,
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

  const [storedLocale, followUp, saved] = yield* Effect.all(
    [loadLocale, loadFollowUp, loadWorkspace],
    { concurrency: "unbounded" },
  );

  const locale = Option.getOrElse(storedLocale, () =>
    resolveLocale(undefined, app.getPreferredSystemLanguages()),
  );

  yield* Ref.set(appState.locale, locale);
  yield* Ref.set(appState.followUp, followUp);
  yield* setMenu;

  // In dev, Vite serves the board instead.
  if (Option.isNone(devUrl)) serveBoard(boardDir());
  servePlayback();

  if (Option.isSome(saved)) {
    const [, opened] = yield* Effect.all([refreshConnections, activate(saved.value)], {
      concurrency: 2,
    });

    if (opened) return;
  }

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
