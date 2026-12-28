import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";

import { Effect, Option, Ref } from "effect";
import type { BrowserWindow } from "electron";

import { Settings } from "../electron/settings.ts";

const loaded = new Set(Object.keys(require.cache));

// Bun reuses a loaded module's export list. Preserve earlier mocks and don't load Electron in CI.
function replaceModule(name: string, factory: () => object) {
  const file = require.resolve(name);
  const previous = require.cache[file]?.exports;
  delete require.cache[file];
  mock.module(file, factory);
  afterAll(() => {
    delete require.cache[file];
    mock.module(file, () => previous ?? require(`${file}?original`));
  });
}

type SettingsPatch = Parameters<typeof Settings.Service.write>[0];

const calls: string[] = [];

const saved: SettingsPatch[] = [];

const bounds = { x: 20, y: 40, width: 1200, height: 800 };

let current: BrowserWindow | undefined;

beforeEach(() => {
  current = undefined;
  calls.length = 0;
  saved.length = 0;
});

class FakeWindow extends EventEmitter {
  readonly webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
  isDestroyed = () => false;
  isVisible = () => false;
  isMinimized = () => false;
  isMaximized = () => false;
  getNormalBounds = () => bounds;

  focus() {
    calls.push("focus");
  }

  show() {
    calls.push("show");
    this.emit("show");
  }

  showInactive() {
    calls.push("showInactive");
  }

  maximize() {
    calls.push("maximize");
  }
}

replaceModule("../electron/runtime.ts", () => ({
  appState: { quitting: Ref.makeUnsafe(false) },
  boardWindow: () => current,
  forkInMain(effect: Effect.Effect<void, never, Settings>) {
    // SAFETY: The close handler only uses Settings.write to save window placement.
    const settings = {
      write: (patch: SettingsPatch): ReturnType<typeof Settings.Service.write> =>
        Effect.sync(() => {
          saved.push(patch);
        }),
    } as typeof Settings.Service;

    Effect.runSync(Effect.provideService(effect, Settings, settings));
  },
  readNow: Ref.getUnsafe,
  runNow() {},
}));

replaceModule("electron", () => ({
  BrowserWindow: FakeWindow,
  screen: { getAllDisplays: () => [] },
  Menu: {},
  app: {},
  desktopCapturer: {},
  nativeImage: {},
  session: {},
  shell: {},
  systemPreferences: {},
}));

const { bringToFront, createBoardWindow, isBackgroundLaunch } =
  await import("../electron/boardWindow.ts");

function launch(visibility: "hidden" | "show" | "inactive", maximized: boolean) {
  current = createBoardWindow(Option.some({ ...bounds, maximized }), {
    visibility,
    preload: "preload.cjs",
    boardArguments: undefined,
    guard() {},
  });

  return current;
}

// Drop imports bound to the fake Electron exports, not modules loaded before this test.
afterAll(() => {
  for (const name of ["boardWindow", "menu", "navigation", "permissions", "systemAccess"]) {
    const file = require.resolve(`../electron/${name}.ts`);

    if (!loaded.has(file)) delete require.cache[file];
  }
});

test("only the explicit background launch argument suppresses activation", () => {
  expect(isBackgroundLaunch(["Cutfac", "--background-launch", "--other"])).toBe(true);
  expect(isBackgroundLaunch(["Cutfac", "--other"])).toBe(false);
});

test.each([
  { visibility: "inactive", maximized: false, expected: ["showInactive"] },
  { visibility: "inactive", maximized: true, expected: ["showInactive", "maximize"] },
  { visibility: "show", maximized: false, expected: ["show"] },
  { visibility: "show", maximized: true, expected: ["maximize", "show"] },
  { visibility: "hidden", maximized: false, expected: [] },
  { visibility: "hidden", maximized: true, expected: [] },
] as const)(
  "board launch with visibility=$visibility and maximized=$maximized",
  ({ visibility, maximized, expected }) => {
    const window = launch(visibility, maximized);

    expect(calls).toEqual([]);
    window.emit("ready-to-show");
    expect(calls).toEqual([...expected]);

    if (visibility === "hidden") {
      window.show();
      window.show();
      expect(calls).toEqual(maximized ? ["show", "maximize", "show"] : ["show", "show"]);
    }
  },
);

test("activation before window creation foregrounds a background launch once ready", () => {
  bringToFront();
  const window = launch("hidden", true);
  expect(calls).toEqual([]);
  window.emit("ready-to-show");
  expect(calls).toEqual(["show", "maximize", "focus"]);
});

test("activation during load does not reclaim focus again when ready", () => {
  const window = launch("hidden", true);
  bringToFront();
  expect(calls).toEqual(["show", "maximize", "focus"]);
  window.emit("ready-to-show");
  expect(calls).toEqual(["show", "maximize", "focus"]);
});

test("close saves an occluded board's place but not a never-shown board's", () => {
  launch("hidden", false).emit("close");
  expect(saved).toEqual([]);
  const window = launch("hidden", false);
  window.show();
  window.emit("close");
  expect(saved).toEqual([{ window: { ...bounds, maximized: false } }]);
});
