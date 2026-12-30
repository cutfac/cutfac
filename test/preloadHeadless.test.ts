import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";

import {
  ACCOUNT_CHANGE_CHANNEL,
  ACCOUNT_GET_CHANNEL,
  ACCOUNT_REFRESH_CHANNEL,
  ACCOUNT_SIGN_IN_CHANNEL,
  ACCOUNT_SIGN_OUT_CHANNEL,
  APPROVAL_REQUESTS_CHANNEL,
  CHOOSE_CONNECTIONS_CHANNEL,
  CONNECTIONS_CHANNEL,
  CONTROL_DELIVERED_CHANNEL,
  CONTROL_PRESENCE_CHANNEL,
  CONTROL_SHOW_CHANNEL,
  CONTROL_STATE_CHANNEL,
  DISMISS_NOTICE_CHANNEL,
  EXTERNAL_ACCESS_CHANNEL,
  REQUEST_APPROVALS_CHANNEL,
  REQUEST_PRESENCE_CHANNEL,
  RESPOND_APPROVAL_CHANNEL,
  REVOKE_EXTERNAL_CLIENT_CHANNEL,
  SET_CONNECTION_CHANNEL,
  SET_EXTERNAL_ACCESS_CHANNEL,
} from "../electron/ipc.ts";
import type {
  AccountState,
  ControlShow,
  CutfacDesktop,
  ExternalAccessSnapshot,
} from "../web/src/desktop.ts";

const ipcRenderer = Object.assign(new EventEmitter(), {
  invoke: mock(
    async (
      _channel: string,
      ..._args: unknown[]
    ): Promise<ExternalAccessSnapshot | AccountState | void> => {},
  ),
  send: mock((_channel: string, ..._args: unknown[]) => {}),
});

let headless: NonNullable<CutfacDesktop["headless"]>;

let account: CutfacDesktop["account"];

const electron = require.resolve("electron");

let original: unknown;

beforeAll(async () => {
  // Bun can't add named exports to the Electron mock already loaded by navigation tests.
  original = require.cache[electron]?.exports;
  delete require.cache[electron];

  const contextBridge = {
    exposeInMainWorld(key: string, desktop: CutfacDesktop) {
      if (key === "cutfacDesktop" && desktop.headless) headless = desktop.headless;

      if (key === "cutfacDesktop") account = desktop.account;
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

const signedOut = { signedIn: false, user: null, status: "signed-out" } as const;

const leaked = { ...signedOut, token: "private" };

test("account calls reject replies carrying private fields", async () => {
  for (const invoke of [account.get, account.signIn, account.refresh, account.signOut]) {
    ipcRenderer.invoke.mockResolvedValueOnce(leaked);
    await expect(invoke()).rejects.toThrow("Invalid account state");
  }

  expect(ipcRenderer.invoke.mock.calls).toEqual([
    [ACCOUNT_GET_CHANNEL],
    [ACCOUNT_SIGN_IN_CHANNEL],
    [ACCOUNT_REFRESH_CHANNEL],
    [ACCOUNT_SIGN_OUT_CHANNEL],
  ]);
  ipcRenderer.invoke.mockResolvedValueOnce(signedOut);
  expect(await account.get()).toEqual(signedOut);
});

test("account events drop private fields by rejecting the entire event", () => {
  const listener = mock();
  const stop = account.onChange(listener);
  ipcRenderer.emit(ACCOUNT_CHANGE_CHANNEL, {}, leaked);
  ipcRenderer.emit(ACCOUNT_CHANGE_CHANNEL, {}, signedOut);
  stop();
  ipcRenderer.emit(ACCOUNT_CHANGE_CHANNEL, {}, signedOut);
  expect(listener.mock.calls).toEqual([[signedOut]]);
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

const prompt = {
  id: "0fa4ac2d-1361-4021-a858-75f4a1163ef5",
  clientKey: "client:studio",
  label: "Studio",
  version: "1.0",
  operation: "state",
};

test("approval subscriptions request a replay, ignore invalid prompts and stop forwarding on unsubscribe", () => {
  const listener = mock();
  const stop = headless.onApprovalRequests(listener);
  expect(ipcRenderer.send.mock.calls).toEqual([[REQUEST_APPROVALS_CHANNEL]]);
  ipcRenderer.emit(APPROVAL_REQUESTS_CHANNEL, {}, [prompt, { ...prompt, id: "invalid" }]);
  ipcRenderer.emit(APPROVAL_REQUESTS_CHANNEL, {}, [prompt]);
  ipcRenderer.emit(APPROVAL_REQUESTS_CHANNEL, {}, []);
  stop();
  ipcRenderer.emit(APPROVAL_REQUESTS_CHANNEL, {}, [prompt]);
  expect(listener.mock.calls).toEqual([[[prompt]], [[]]]);
});

test("the access bridge returns snapshots and forwards the exact client key and approval decision", async () => {
  const initial = { enabled: true, approvedClients: [] };
  const disabled = { ...initial, enabled: false };
  const decision = { id: prompt.id, allow: false };
  ipcRenderer.invoke
    .mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(disabled)
    .mockResolvedValueOnce(disabled);
  expect(await headless.externalAccess()).toEqual(initial);
  expect(await headless.setExternalAccess(false)).toEqual(disabled);
  expect(await headless.revokeExternalClient(prompt.clientKey)).toEqual(disabled);
  await headless.respondApproval(decision);
  expect(ipcRenderer.invoke.mock.calls).toEqual([
    [EXTERNAL_ACCESS_CHANNEL],
    [SET_EXTERNAL_ACCESS_CHANNEL, false],
    [REVOKE_EXTERNAL_CLIENT_CHANNEL, prompt.clientKey],
    [RESPOND_APPROVAL_CHANNEL, decision],
  ]);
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
