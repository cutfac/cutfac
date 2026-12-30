import path from "node:path";

import { Effect, Layer, ManagedRuntime, Option, Predicate, Ref } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { app, shell } from "electron";

import { AppData } from "../src/core/appData.ts";
import { envVar } from "../src/core/env.ts";
import { LogDir, logToFile } from "../src/core/logFile.ts";
import { errorReports } from "../src/errorReports.ts";
import { Account, accountStorageLayer } from "./account.ts";
import { safeStorageCipher } from "./accountCipher.ts";
import {
  AccountApiUrl,
  AccountRequestError,
  DEFAULT_API_URL,
  normalizeApiUrl,
} from "./accountRequests.ts";
import { AgentFixes } from "./agents.ts";
import { AppState } from "./appState.ts";
import { controlLayer } from "./controlHost.ts";
import { devLaunchOf, type DevLaunch } from "./devEnv.ts";
import { Downloads } from "./downloads.ts";
import { FirstWorkspace } from "./firstWorkspace.ts";
import { ACCOUNT_CHANGE_CHANNEL, LICENSE_CHANGE_CHANNEL } from "./ipc.ts";
import { License } from "./license.ts";
import { NetHttpClient } from "./netHttp.ts";
import { platform } from "./platform.ts";
import { licenseSettings, Settings } from "./settings.ts";
import { shutDown } from "./shutdown.ts";
import { Install, ServerEnv, type InstallInfo } from "./sidecar.ts";
import { SystemAccess } from "./systemAccess.ts";
import { ThisMac } from "./thisMac.ts";
import { boardNotices, updateFeed } from "./updateFeed.ts";
import { Updates } from "./updates.ts";
import { chooseDownload } from "./workspaceFiles.ts";
import { WorkspaceServer } from "./workspaceServer.ts";

// The packaged app ignores what the dev runner launches with, so another program can't open it on a
// page of its choosing.
export const devLaunch = app.isPackaged ? Option.none<DevLaunch>() : Effect.runSync(devLaunchOf);

export const installInfo = (): InstallInfo => ({
  packaged: app.isPackaged,
  appPath: app.getAppPath(),
  resourcesPath: process.resourcesPath,
  logsPath: app.getPath("logs"),
  homePath: app.getPath("home"),
  launchEnv: process.env,
  devPort: Option.map(devLaunch, ({ serverPort }) => serverPort),
});

const appData = Layer.sync(AppData, () => Option.some(app.getPath("userData")));

const appReports = errorReports("app").pipe(Layer.provide([appData, NetHttpClient, platform]));

export const appLog = logToFile("app").pipe(
  Layer.provide([Layer.sync(LogDir, () => Option.some(app.getPath("logs"))), appReports, platform]),
);

const settings = Layer.unwrap(
  Effect.sync(() =>
    Settings.layer({
      dir: app.getPath("userData"),
      defaultLibrary: path.join(app.getPath("videos"), app.getName()),
    }),
  ),
);

export const appState = Effect.runSync(AppState.make);

export const readNow = <A>(ref: Ref.Ref<A>) => Effect.runSync(Ref.get(ref));

export const boardWindow = () => Option.getOrUndefined(readNow(appState.window));

const sendToBoard = (channel: string, ...args: unknown[]) => {
  const window = boardWindow();

  if (window !== undefined && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send(channel, ...args);
  }
};

const base = Layer.mergeAll(
  platform,
  Layer.sync(Install, installInfo),
  appData,
  Layer.succeed(AppState, appState),
);

const services = Layer.mergeAll(settings, ServerEnv.layer, NetHttpClient, appLog, updateFeed).pipe(
  Layer.provideMerge(base),
);

const license = Layer.unwrap(
  Effect.sync(() =>
    app.isPackaged
      ? License.layer(Effect.sync(() => sendToBoard(LICENSE_CHANGE_CHANNEL))).pipe(
          Layer.provide([licenseSettings, ThisMac.layer]),
        )
      : License.unavailable,
  ),
);

const updates = Updates.layer(boardNotices(boardWindow));

const account = Account.layer({
  openExternal: (url) =>
    Effect.tryPromise({
      try: () => shell.openExternal(url),
      catch: () => new AccountRequestError({ reason: "unavailable", message: "browser_failed" }),
    }),
  onAccountChange: (state) => Effect.sync(() => sendToBoard(ACCOUNT_CHANGE_CHANNEL, state)),
  onPlanChange: Effect.sync(() => {
    sendToBoard(LICENSE_CHANGE_CHANNEL);
    forkInMain(Effect.flatMap(Updates, (u) => u.recheckHeld));
  }),
}).pipe(
  Layer.provide([
    Layer.effect(
      AccountApiUrl,
      app.isPackaged
        ? Effect.succeed(DEFAULT_API_URL)
        : Effect.map(envVar("CUTFAC_API_URL"), (raw) =>
            normalizeApiUrl(Option.getOrUndefined(raw)),
          ),
    ),
    Layer.unwrap(
      Effect.sync(() =>
        accountStorageLayer({ dir: app.getPath("userData"), cipher: safeStorageCipher }),
      ),
    ),
  ]),
);

export const appServices = Layer.mergeAll(
  controlLayer(() => app.getPath("userData"), {
    notifyAttention: (window) => {
      if (window.isDestroyed() || window.isFocused()) return;

      if (process.platform === "darwin") app.dock?.bounce("informational");
      else window.flashFrame(true);
    },
  }),
  Downloads.layer({
    downloads: () => app.getPath("downloads"),
    choose: (suggestion) => chooseDownload(boardWindow(), suggestion),
    reveal: (file) => shell.showItemInFolder(file),
  }),
  FirstWorkspace.layer,
  AgentFixes.layer,
  SystemAccess.layer,
  updates.pipe(Layer.provideMerge(Layer.mergeAll(license, account))),
).pipe(Layer.provideMerge(WorkspaceServer.layer), Layer.provideMerge(services));

export type AppServices = Layer.Success<typeof appServices>;

const runtime = ManagedRuntime.make(appServices);

// Electron prefixes the message with the error's name, which the board shows.
const plainError = (error: PlatformError | { readonly message: string }) =>
  Predicate.isTagged(error, "PlatformError") && error.cause instanceof Error
    ? error.cause
    : new Error(error.message);

/** Runs `effect` from one of Electron's callbacks, which waits on a promise. */
export const runInMain = <A, E extends PlatformError | { readonly message: string }>(
  effect: Effect.Effect<A, E, AppServices>,
) => runtime.runPromise(Effect.mapError(effect, plainError));

export const forkInMain = <A, E>(effect: Effect.Effect<A, E, AppServices>) =>
  void runtime.runFork(effect);

export const runNow = (effect: Effect.Effect<void, never, AppServices>) => {
  if (runtime.cachedContext !== undefined) runtime.runSync(effect);
};

export const shutDownMain = <E>(save: Effect.Effect<void, E, AppServices>) =>
  shutDown(runtime, save);
