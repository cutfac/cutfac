import path from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, Option, Ref, Schema, Semaphore } from "effect";
import { app, type BrowserWindow } from "electron";

import { describeError } from "../src/core/errors.ts";
import type { AppCommand, EditCommand, OnboardingStep } from "../web/src/desktop.ts";
import { closeNotifications } from "./attention.ts";
import { changingWorkspace } from "./boardDocument.ts";
import { BOARD_URL, boardPage, itemPage, onboardingPage, originOf } from "./boardPages.ts";
import {
  bringToFront,
  createBoardWindow,
  isAppUrl,
  isBackgroundLaunch,
  showIfRequested,
} from "./boardWindow.ts";
import { handleDevTools } from "./devTools.ts";
import { showStartFailure } from "./dialogs.ts";
import { APP_COMMAND_CHANNEL, EDIT_COMMAND_CHANNEL, LICENSE_KEY_REQUEST_CHANNEL } from "./ipc.ts";
import { License } from "./license.ts";
import { MESSAGES } from "./messages.ts";
import { coordinateOpen, type OpenFlow } from "./openFlow.ts";
import type { PortTaken } from "./ports.ts";
import { appState, boardWindow, devLaunch, forkInMain, readNow } from "./runtime.ts";
import {
  loadPage,
  loadWindowPlace,
  saveWorkspace,
  Settings,
  type SettingsNotSaved,
} from "./settings.ts";
import type { SidecarFailed } from "./sidecar.ts";
import { WorkspaceServer } from "./workspaceServer.ts";

export const devUrl = Option.map(devLaunch, ({ url }) => url);

const visibility = isBackgroundLaunch(process.argv)
  ? "hidden"
  : Option.exists(devLaunch, ({ restart }) => restart)
    ? "inactive"
    : "show";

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

const windowLock = Semaphore.makeUnsafe(1);

const currentWindow = Effect.map(
  Ref.get(appState.window),
  Option.filter((window) => !window.isDestroyed()),
);

const prepareBoardWindow: Effect.Effect<BrowserWindow, never, Settings> = Effect.gen(function* () {
  return createBoardWindow(yield* loadWindowPlace, {
    preload: preloadPath,
    boardArguments: devTools?.boardArguments,
    visibility,
    guard: readNow(guardWindow),
  });
});

const discardWindow = (window: BrowserWindow) =>
  Effect.acquireUseRelease(
    Ref.set(appState.discardingWindow, true),
    () =>
      Effect.gen(function* () {
        if (Option.contains(yield* Ref.get(appState.window), window)) {
          yield* Ref.set(appState.window, Option.none());
        }

        if (!window.isDestroyed()) yield* Effect.sync(() => window.destroy());
      }),
    () => Ref.set(appState.discardingWindow, false),
  );

const showIn = Effect.fn("main.showIn")(function* (
  prepared: BrowserWindow,
  url: string,
  title: string,
) {
  const window = prepared.isDestroyed() ? yield* prepareBoardWindow : prepared;

  yield* Ref.set(
    appState.origin,
    Option.getOrElse(originOf(url), () => ""),
  );

  yield* Ref.set(appState.window, Option.some(window));

  window.setTitle(title);

  yield* Effect.tryPromise({
    try: () => window.loadURL(url),
    catch: (cause) =>
      new BoardNotShown({ message: `Could not load ${url}: ${describeError(cause)}` }),
  }).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        if (visibility === "inactive") window.showInactive();
        else if (visibility === "show") window.show();
        else showIfRequested(window);
      }),
    ),
  );

  if (!window.isDestroyed()) window.webContents.navigationHistory.clear();
});

const show = Effect.fn("main.show")(function* (url: string, title: string) {
  const current = yield* currentWindow;
  yield* showIn(Option.isSome(current) ? current.value : yield* prepareBoardWindow, url, title);
});

export const open = Effect.fn("main.open")(
  function* (workspace: string, entry: "setup" | "editor" = "setup") {
    const page = Effect.map(
      loadPage(workspace),
      Option.getOrElse(() => ""),
    );

    type OpenError = BoardNotShown | SidecarFailed | PortTaken | SettingsNotSaved;

    const server = yield* WorkspaceServer;
    const settings = yield* Effect.context<Settings>();

    const provided = <A, E>(effect: Effect.Effect<A, E, Settings>) =>
      Effect.provideContext(effect, settings);

    type Served = Option.Option.Value<Effect.Success<typeof server.active>>;

    const flow: OpenFlow<BrowserWindow, Served, OpenError> = {
      currentWindow,
      active: server.active,
      serve: server.serve(workspace),
      page: entry === "editor" ? Effect.succeed("#/new/skip") : provided(page),
      prepareWindow: provided(prepareBoardWindow),
      discardWindow,
      stopServer: server.stop,
      save: provided(
        Effect.all([closeNotifications(), saveWorkspace(workspace, entry)], {
          concurrency: 2,
          discard: true,
        }),
      ),
      show: (window, active, hash) =>
        provided(
          Effect.gen(function* () {
            yield* Ref.set(appState.workspace, Option.some(workspace));

            const origin = Option.getOrElse(devUrl, () => active.url);

            yield* showIn(
              window,
              boardPage(origin, hash, app.getVersion(), active.playbackId),
              path.basename(workspace),
            );
          }),
        ),
    };

    return yield* coordinateOpen(flow);
  },
  changingWorkspace,
  windowLock.withPermits(1),
);

/** Closes the workspace, if one is open, and shows the first launch on `step`. */
export const showOnboarding = Effect.fn("main.showOnboarding")(
  function* (step: OnboardingStep) {
    yield* Effect.flatMap(WorkspaceServer, (server) => server.stop);
    yield* Ref.set(appState.workspace, Option.none());
    yield* closeNotifications();
    yield* show(boardPage(boardUrl, onboardingPage(step), app.getVersion()), "Cutfac");
  },
  changingWorkspace,
  windowLock.withPermits(1),
);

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
