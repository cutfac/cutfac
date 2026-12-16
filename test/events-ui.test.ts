import { afterAll, afterEach, beforeAll, expect, jest, test } from "bun:test";

class FakeSource extends EventTarget {
  static opened: FakeSource[] = [];
  closed = false;

  constructor(readonly url: string) {
    super();
    FakeSource.opened.push(this);
  }

  close() {
    this.closed = true;
  }

  emit(type: string) {
    this.dispatchEvent(new Event(type));
  }
}

let events: typeof import("../web/src/api/events.ts");

let watchRender: typeof import("../web/src/renderApi.ts").onItemRender;

const { location, EventSource } = globalThis;

beforeAll(async () => {
  // The API client reads its base once for the whole run: the one test/boardServer.ts gives it.
  const board = { search: "?api=http://cutfac.test" };
  Object.assign(globalThis, { location: board, EventSource: FakeSource });
  events = await import("../web/src/api/events.ts");
  watchRender = (await import("../web/src/renderApi.ts")).onItemRender;
});

afterAll(() => {
  Object.assign(globalThis, { location, EventSource });
});

afterEach(() => {
  jest.useRealTimers();
  FakeSource.opened = [];
});

const live = () => FakeSource.opened.filter((source) => !source.closed);

test("a change stream that goes quiet without closing is opened again, and listeners reload", async () => {
  jest.useFakeTimers();
  let reloads = 0;
  const stop = events.onWorkspaceChange(() => reloads++);
  await Promise.resolve();
  const [first] = live();
  first?.emit("open");

  jest.advanceTimersByTime(events.SILENT_MS);

  const [second] = live();
  expect(second).not.toBe(first);
  expect(reloads).toBe(0);

  second?.emit("open");
  expect(reloads).toBe(1);

  stop();
  expect(live()).toEqual([]);
});

test("pings keep a quiet stream open", async () => {
  jest.useFakeTimers();
  const stop = events.onWorkspaceChange(() => {});
  await Promise.resolve();
  const [source] = live();
  source?.emit("open");

  for (let i = 0; i < 3; i++) {
    jest.advanceTimersByTime(events.SILENT_MS - 1);
    source?.emit("ping");
  }

  expect(live()).toHaveLength(1);
  expect(live()[0]).toBe(source);
  stop();
});

test("a stream the browser reconnects after an error tells listeners to reload what they missed", async () => {
  let reloads = 0;
  const stop = events.onWorkspaceChange(() => reloads++);
  await Promise.resolve();
  const [source] = live();

  source?.emit("open");
  source?.emit("change");
  source?.emit("error");
  source?.emit("open");

  expect(reloads).toBe(2);
  stop();
});

test("a run stream that goes quiet without closing is opened again, so the run's end still arrives", () => {
  jest.useFakeTimers();
  const heard: string[] = [];
  const stop = events.onAgentRun("item", (message) => heard.push(message.type));
  const [first] = live();
  first?.emit("open");

  jest.advanceTimersByTime(events.SILENT_MS);

  const [second] = live();
  expect(second).not.toBe(first);
  second?.dispatchEvent(new MessageEvent("run", { data: "f1" }));
  expect(heard).toEqual(["run"]);

  stop();
  expect(live()).toEqual([]);
});

test("the editor shares one live connection and stops hearing the previous item on navigation", async () => {
  const heard: string[] = [];
  const leave = events.onWorkspaceChange(() => heard.push("changed"));
  const stopRun = events.onAgentRun("one", (event) => heard.push(event.type));
  const stopRender = watchRender("one", (state) => heard.push(state?.status ?? "idle"));

  try {
    await Promise.resolve();
    expect(FakeSource.opened).toHaveLength(1);
    expect(live()).toHaveLength(1);
    const [source] = live();
    source?.emit("change");
    source?.dispatchEvent(new MessageEvent("run", { data: "f1" }));
    source?.dispatchEvent(new MessageEvent("render", { data: "null" }));
    expect(heard).toEqual(["changed", "run", "idle"]);

    stopRender();
    expect(live()[0]).toBe(source);
    stopRun();

    const stopNext = events.onAgentRun("two", (event) => heard.push(event.type));

    try {
      expect(live()).toHaveLength(1);
      source?.dispatchEvent(new MessageEvent("run", { data: "late" }));
      live()[0]?.dispatchEvent(
        new MessageEvent("agent", { data: '{"type":"text","text":"next"}' }),
      );
      expect(heard.slice(3)).toEqual(["text"]);
    } finally {
      stopNext();
    }

    await Promise.resolve();
    live()[0]?.emit("change");
    expect(heard.at(-1)).toBe("changed");
  } finally {
    stopRun();
    stopRender();
    leave();
  }

  expect(live()).toHaveLength(0);
});
