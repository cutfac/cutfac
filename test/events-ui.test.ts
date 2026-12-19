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

test("a run stream opening tells the board before replay messages arrive", () => {
  const order: string[] = [];

  const stop = events.onAgentRun(
    "opened",
    (message) => order.push(message.type),
    () => order.push("open"),
  );

  const [first] = live();
  first?.emit("open");
  first?.dispatchEvent(new MessageEvent("run", { data: "f1" }));
  first?.emit("open");
  first?.dispatchEvent(new MessageEvent("run", { data: "f2" }));

  expect(order).toEqual(["open", "run", "open", "run"]);
  stop();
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

test("a failed editor stream recovers changes promptly even when the browser stops retrying", async () => {
  jest.useFakeTimers();
  let reloads = 0;
  const leave = events.onWorkspaceChange(() => reloads++);
  const stop = events.onAgentRun("offline", () => {});

  try {
    const first = live()[0];
    first?.emit("open");
    first?.emit("error");
    jest.advanceTimersByTime(2000);
    const [next] = live();
    expect(next).not.toBe(first);
    next?.emit("open");
    expect(reloads).toBe(1);
    next?.emit("error");
    stop();
    leave();
    jest.advanceTimersByTime(events.SILENT_MS);
    expect(live()).toEqual([]);
  } finally {
    stop();
    leave();
  }
});

test("background edits only refresh matching videos, including nested items in the same batch", async () => {
  const touched: string[] = [];

  const stop = events.onWorkspaceChange((affects) => {
    for (const id of ["video", "video-2", "series/바다", "series/산"]) {
      if (affects(id)) touched.push(id);
    }
  });

  try {
    await Promise.resolve();
    const [source] = live();
    const items = ["video-2/history/history.yaml", "series/바다/composition.json".normalize("NFD")];
    source?.dispatchEvent(new MessageEvent("change", { data: JSON.stringify({ items }) }));
    expect(touched).toEqual(["video-2", "series/바다"]);
    touched.length = 0;
    source?.emit("change");
    expect(touched).toHaveLength(4);
  } finally {
    stop();
  }
});
