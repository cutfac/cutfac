import { afterAll, afterEach, beforeAll, expect, jest, mock, spyOn, test } from "bun:test";

import { CANVAS_WRITE_TIMEOUT_MS } from "../web/src/components/editor/canvas-transactions.ts";
import { addNote, mountBoard, stubBrowser } from "./canvasReloadSupport.ts";

const browser = { restore: () => {} };

beforeAll(async () => {
  browser.restore = await stubBrowser();
});

afterEach(() => {
  jest.useRealTimers();
  mock.restore();
});

afterAll(() => browser.restore());

/** Chromium opens at most six HTTP/1.1 connections to one host. */
const CONNECTIONS = 6;

interface Reached {
  readonly method: string;
  readonly signal: AbortSignal | undefined;
}

/**
 * A browser's fetch against a server that refuses every canvas write and never answers a reload. A
 * request waits for a free connection and holds it until it's answered or aborted.
 */
function hungServer() {
  const waiting: Array<() => void> = [];
  const reached: Reached[] = [];
  const connections = { open: 0 };

  const answer = ({ method, signal }: Reached) =>
    method === "POST"
      ? Promise.resolve(
          Response.json({ error: "That item changed on the board." }, { status: 409 }),
        )
      : new Promise<Response>((_, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });

  const fetch = (_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const request = { method: init?.method ?? "GET", signal: init?.signal ?? undefined };

      const connect = () => {
        connections.open += 1;
        reached.push(request);
        answer(request)
          .then(resolve, reject)
          .finally(() => {
            connections.open -= 1;
            waiting.shift()?.();
          });
      };

      if (connections.open < CONNECTIONS) connect();
      else waiting.push(connect);
    });

  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }),
  );

  return {
    posts: () => reached.filter((request) => request.method === "POST").length,
    reloads: () => reached.filter((request) => request.method === "GET"),
  };
}

test("six writes that time out on a hung server release every connection, and a seventh still sends", async () => {
  const { toast } = await import("sonner");

  spyOn(toast, "error").mockImplementation(() => "");
  spyOn(toast, "dismiss").mockImplementation(() => "");
  const server = hungServer();
  const { planning } = await mountBoard("hung-server");

  for (let write = 1; write <= 6; write += 1) {
    const { landed } = await addNote(planning, CANVAS_WRITE_TIMEOUT_MS);

    expect(await landed).toBe(false);
  }

  const reloads = server.reloads();

  expect(reloads).toHaveLength(6);
  expect(reloads.filter((reload) => !reload.signal?.aborted)).toHaveLength(0);
  await addNote(planning, CANVAS_WRITE_TIMEOUT_MS);

  expect(server.posts()).toBe(7);
});
