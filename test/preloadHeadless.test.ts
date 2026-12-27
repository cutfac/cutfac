import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";

import {
  CHOOSE_CONNECTIONS_CHANNEL,
  CONNECTIONS_CHANNEL,
  CONTROL_DELIVERED_CHANNEL,
  CONTROL_PRESENCE_CHANNEL,
  CONTROL_SHOW_CHANNEL,
  CONTROL_STATE_CHANNEL,
  DISMISS_NOTICE_CHANNEL,
  REQUEST_PRESENCE_CHANNEL,
  SET_CONNECTION_CHANNEL,
} from "../electron/ipc.ts";
import type { ControlShow, CutfacDesktop } from "../web/src/desktop.ts";

const ipcRenderer = Object.assign(new EventEmitter(), {
  invoke: mock(async (_channel: string, ..._args: unknown[]) => {}),
  send: mock((_channel: string, ..._args: unknown[]) => {}),
});

let headless: NonNullable<CutfacDesktop["headless"]>;

const electron = require.resolve("electron");

let original: unknown;

beforeAll(async () => {
  // Bun can't add named exports to the Electron mock already loaded by navigation tests.
  original = require.cache[electron]?.exports;
  delete require.cache[electron];

  const contextBridge = {
    exposeInMainWorld(key: string, desktop: CutfacDesktop) {
      if (key === "cutfacDesktop" && desktop.headless) headless = desktop.headless;
    },
  };

  mock.module("electron", () => ({ contextBridge, ipcRenderer }));
  const version = Object.getOwnPropertyDescriptor(process, "getSystemVersion");

  try {
    Object.defineProperty(process, "getSystemVersion", { configurable: true, value: () => "15" });
    await import("../electron/preload.ts");
  } finally {
    if (version) Object.defineProperty(process, "getSystemVersion", version);
    else Reflect.deleteProperty(process, "getSystemVersion");
  }
});

beforeEach(() => {
  ipcRenderer.send.mockClear();
  ipcRenderer.invoke.mockClear();
});

afterAll(() => {
  delete require.cache[electron];
  // Keep the real module lazy: importing it downloads Electron on CI.
  mock.module("electron", () => original ?? import(`${electron}?original`));
});

test("show acknowledges the delivered token only after forwarding to a mounted listener", () => {
  const show = { root: "/work", id: "clip", time: 2 };

  const listener = mock((_show: ControlShow) => {
    expect(ipcRenderer.send).not.toHaveBeenCalled();
  });

  const stop = headless.onShow(listener);
  ipcRenderer.emit(CONTROL_SHOW_CHANNEL, {}, show, "delivery-1");
  expect(ipcRenderer.send.mock.calls).toEqual([[CONTROL_DELIVERED_CHANNEL, "delivery-1"]]);
  stop();
  ipcRenderer.emit(CONTROL_SHOW_CHANNEL, {}, show, "delivery-2");
  expect(listener.mock.calls).toEqual([[show]]);
  expect(ipcRenderer.send).toHaveBeenCalledTimes(1);
});

test("presence requests an initial snapshot and forwards updates only until unsubscribe", () => {
  const listener = mock();
  const stop = headless.onPresence(listener);
  expect(ipcRenderer.send.mock.calls).toEqual([[REQUEST_PRESENCE_CHANNEL]]);

  const records = [
    { root: "/work", agent: "codex", working: true, clientInfo: { name: "Codex", version: "1" } },
  ];

  ipcRenderer.emit(CONTROL_PRESENCE_CHANNEL, {}, records);
  stop();
  ipcRenderer.emit(CONTROL_PRESENCE_CHANNEL, {}, []);
  expect(listener.mock.calls).toEqual([[records]]);
});

test("headless connection requests and board state use the main process IPC contracts", async () => {
  const choices = [{ agent: "codex", enabled: true }] as const;

  const state = {
    workspace: { root: "/work", name: "Studio" },
    tabs: ["clip"],
    focusedItem: "clip",
  };

  await headless.connections();
  await headless.setConnection("claude", false);
  await headless.chooseConnections(choices);
  await headless.dismissNotice();
  headless.reportState(state);
  expect(ipcRenderer.invoke.mock.calls).toEqual([
    [CONNECTIONS_CHANNEL],
    [SET_CONNECTION_CHANNEL, { agent: "claude", enabled: false }],
    [CHOOSE_CONNECTIONS_CHANNEL, choices],
    [DISMISS_NOTICE_CHANNEL],
  ]);
  expect(ipcRenderer.send.mock.calls).toEqual([[CONTROL_STATE_CHANNEL, state]]);
});
