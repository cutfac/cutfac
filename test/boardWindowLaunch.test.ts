import { afterAll, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";

import { Option } from "effect";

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

const calls: string[] = [];

class FakeWindow extends EventEmitter {
  readonly webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });

  show() {
    calls.push("show");
  }

  showInactive() {
    calls.push("showInactive");
  }

  maximize() {
    calls.push("maximize");
  }
}

replaceModule("../electron/runtime.ts", () => ({
  appState: {},
  boardWindow() {},
  forkInMain() {},
  readNow() {},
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

const { createBoardWindow, isBackgroundLaunch } = await import("../electron/boardWindow.ts");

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
  { inactive: true, maximized: false, expected: ["showInactive"] },
  { inactive: true, maximized: true, expected: ["showInactive", "maximize"] },
  { inactive: false, maximized: false, expected: ["show"] },
  { inactive: false, maximized: true, expected: ["maximize", "show"] },
])(
  "board launch with inactive=$inactive and maximized=$maximized",
  ({ inactive, maximized, expected }) => {
    calls.length = 0;
    const place = Option.some({ x: 0, y: 0, width: 1280, height: 860, maximized });

    const window = createBoardWindow(place, {
      inactive,
      preload: "preload.cjs",
      boardArguments: undefined,
      guard() {},
    });

    expect(calls).toEqual([]);
    window.emit("ready-to-show");
    expect(calls).toEqual([...expected]);
  },
);
