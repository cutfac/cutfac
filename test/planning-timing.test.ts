import { expect, test } from "bun:test";

import {
  joinTiming,
  parseRunLog,
  type ItemTiming,
  type PageTiming,
  type RunLogEvent,
} from "../tools/planning-timing-data.ts";
import { createPlanningTiming } from "../web/src/lib/planning-timing.ts";

type EntryDetail = { readonly item?: string; readonly revision?: number; readonly nodes?: number };

// SAFETY: Bun's PerformanceEntry typing omits the User Timing detail carried by marks and measures.
const entryDetail = (entry: PerformanceEntry | undefined): EntryDetail =>
  (entry as PerformanceMark & { readonly detail: EntryDetail }).detail;

function animationFrames() {
  let nextFrame = 1;
  const frames: Array<FrameRequestCallback> = [];

  return {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      frames.push(callback);

      return nextFrame++;
    },
    scheduled: () => frames.length,
    paint: (timestamp: number) => {
      for (const callback of frames.splice(0)) callback(timestamp);
    },
  };
}

function frameStubs() {
  const originalNow = Object.getOwnPropertyDescriptor(performance, "now");

  const originalAnimationFrame = Object.getOwnPropertyDescriptor(
    globalThis,
    "requestAnimationFrame",
  );

  let now = 0;
  const frames = animationFrames();

  Object.defineProperty(performance, "now", { configurable: true, value: () => now });
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    value: frames.requestAnimationFrame,
  });

  return {
    ...frames,
    setNow: (value: number) => {
      now = value;
    },
    restore: () => {
      if (originalNow !== undefined) Object.defineProperty(performance, "now", originalNow);
      else Reflect.deleteProperty(performance, "now");

      if (originalAnimationFrame !== undefined)
        Object.defineProperty(globalThis, "requestAnimationFrame", originalAnimationFrame);
      else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
    },
  };
}

test("planning timing pairs one display measure per received revision and measures each canvas edit once", () => {
  const frames = frameStubs();

  try {
    performance.clearMarks();
    performance.clearMeasures();

    const timing = createPlanningTiming(() => true);

    timing.notePlanningReceived("item-a", 5);
    const mark5 = performance.getEntriesByName("cutfac:planning:received", "mark")[0];

    expect(entryDetail(mark5)).toEqual({ item: "item-a", revision: 5 });
    timing.notePlanningShown("item-a", 5, 12);
    timing.notePlanningShown("item-a", 5, 99);

    frames.paint(110);
    expect(performance.getEntriesByName("cutfac:planning:display", "measure")).toHaveLength(0);
    frames.paint(126);

    const displays = performance.getEntriesByName("cutfac:planning:display", "measure");

    expect(displays).toHaveLength(1);
    expect(displays[0]?.startTime).toBe(mark5?.startTime);
    expect(displays[0]?.duration).toBe(126 - (mark5?.startTime ?? 0));
    expect(entryDetail(displays[0])).toEqual({ item: "item-a", revision: 5, nodes: 12 });

    timing.notePlanningReceived("item-a", 4);
    timing.notePlanningShown("item-a", 4, 3);
    frames.paint(130);
    frames.paint(140);

    expect(performance.getEntriesByName("cutfac:planning:received", "mark")).toHaveLength(1);
    expect(performance.getEntriesByName("cutfac:planning:display", "measure")).toHaveLength(1);

    timing.notePlanningReceived("item-a", 6);
    const mark6 = performance.getEntriesByName("cutfac:planning:received", "mark")[1];

    expect(entryDetail(mark6)).toEqual({ item: "item-a", revision: 6 });
    timing.notePlanningShown("item-a", 6, 7);
    timing.notePlanningShown("item-a", 5, 8);
    frames.paint(150);
    frames.paint(165);

    const nextDisplays = performance.getEntriesByName("cutfac:planning:display", "measure");

    expect(nextDisplays).toHaveLength(2);
    expect(nextDisplays[1]?.startTime).toBe(mark6?.startTime);
    expect(nextDisplays[1]?.duration).toBe(165 - (mark6?.startTime ?? 0));
    expect(entryDetail(nextDisplays[1])).toEqual({ item: "item-a", revision: 6, nodes: 7 });

    frames.setNow(200);
    timing.noteCanvasEdit();
    timing.noteCanvasCommitted(30);
    timing.noteCanvasCommitted(30);
    frames.paint(220);
    frames.paint(240);

    const edits = performance.getEntriesByName("cutfac:canvas:edit", "measure");

    expect(edits).toHaveLength(1);
    expect(edits[0]?.startTime).toBe(200);
    expect(edits[0]?.duration).toBe(40);
    expect(entryDetail(edits[0])).toEqual({ nodes: 30 });

    timing.noteCanvasCommitted(30);
    frames.paint(250);
    frames.paint(260);

    expect(performance.getEntriesByName("cutfac:canvas:edit", "measure")).toHaveLength(1);
  } finally {
    performance.clearMarks();
    performance.clearMeasures();
    frames.restore();
  }
});

test("a hidden commit waits for the canvas window's own visible paint, not the opener's frames", () => {
  const opener = frameStubs();
  const canvas = animationFrames();
  const doc = Object.assign(new EventTarget(), { hidden: true });

  const view = {
    document: doc,
    performance: { timeOrigin: performance.timeOrigin + 500 },
    requestAnimationFrame: canvas.requestAnimationFrame,
  };

  try {
    performance.clearMarks();
    performance.clearMeasures();
    const timing = createPlanningTiming(() => true);

    opener.setNow(1_000);
    timing.notePlanningBook("item-a", { revision: 14, versions: [{ id: "result" }] });
    opener.setNow(1_087);
    timing.notePlanningShown("item-a", 14, 37, view);
    expect(canvas.scheduled()).toBe(0);

    opener.setNow(9_790);
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    canvas.paint(9_300);
    expect(performance.getEntriesByName("cutfac:planning:display")).toHaveLength(0);
    canvas.paint(9_316);
    const displays = performance.getEntriesByName("cutfac:planning:display");

    expect(displays).toHaveLength(1);
    expect(displays[0]?.startTime).toBe(1_000);
    expect(displays[0]?.duration).toBe(8_816);
    expect(entryDetail(displays[0])).toEqual({ item: "item-a", revision: 14, nodes: 37 });
  } finally {
    performance.clearMarks();
    performance.clearMeasures();
    opener.restore();
  }
});

test("a late planning receipt pairs with the first canvas commit and its original paint", () => {
  const frames = frameStubs();

  try {
    performance.clearMarks();
    performance.clearMeasures();

    const timing = createPlanningTiming(() => true);

    frames.setNow(50);
    timing.notePlanningShown("item-a", 12, 37);
    frames.paint(64);
    frames.setNow(70);
    timing.notePlanningShown("item-a", 12, 39);
    frames.paint(80);
    expect(performance.getEntriesByName("cutfac:planning:display", "measure")).toHaveLength(0);

    frames.setNow(100);
    timing.notePlanningReceived("item-a", 12);
    timing.notePlanningReceived("item-a", 12);
    frames.paint(112);
    frames.paint(128);

    const displays = performance.getEntriesByName("cutfac:planning:display", "measure");
    const marks = performance.getEntriesByName("cutfac:planning:received", "mark");

    expect(displays).toHaveLength(1);
    expect(entryDetail(displays[0])).toEqual({ item: "item-a", revision: 12, nodes: 37 });
    expect(marks).toHaveLength(1);
    expect(marks[0]?.startTime).toBe(50);
    expect(displays[0]?.startTime).toBe(marks[0]?.startTime);
    expect(displays[0]?.duration).toBe(30);
  } finally {
    performance.clearMarks();
    performance.clearMeasures();
    frames.restore();
  }
});

test("manual saves do not count as results, but new agent versions and canvas changes do", () => {
  const frames = frameStubs();

  try {
    performance.clearMarks();
    performance.clearMeasures();
    const timing = createPlanningTiming(() => true);
    const versions = [{ id: "agent" }, { id: "copy", manual: true }] as const;

    timing.notePlanningBook("item-a", { revision: 4, versions: [versions[0]] });
    timing.notePlanningBook("item-a", { revision: 5, versions });
    timing.notePlanningShown("item-a", 5, 12);
    frames.paint(10);
    frames.paint(20);

    frames.setNow(30);
    timing.notePlanningBook("item-a", { revision: 6, versions, canvasChanges: [{ revision: 6 }] });
    timing.notePlanningShown("item-a", 6, 13);
    frames.paint(40);
    frames.paint(50);

    frames.setNow(60);
    timing.notePlanningBook("item-a", {
      revision: 7,
      versions: [...versions, { id: "next" }],
      canvasChanges: [{ revision: 6 }],
    });
    timing.notePlanningShown("item-a", 7, 14);
    frames.paint(70);
    frames.paint(80);

    const displays = performance.getEntriesByName("cutfac:planning:display", "measure");

    expect(displays.map((entry) => entryDetail(entry).revision)).toEqual([6, 7]);
  } finally {
    performance.clearMarks();
    performance.clearMeasures();
    frames.restore();
  }
});

test("planning timing tracks revisions per item so a lower revision on another item still shows", () => {
  const frames = frameStubs();

  try {
    performance.clearMarks();
    performance.clearMeasures();

    const timing = createPlanningTiming(() => true);

    timing.notePlanningReceived("item-a", 11);
    timing.notePlanningShown("item-a", 11, 20);
    frames.paint(100);
    frames.paint(110);

    timing.notePlanningReceived("item-b", 5);
    const markB = performance.getEntriesByName("cutfac:planning:received", "mark")[1];

    expect(entryDetail(markB)).toEqual({ item: "item-b", revision: 5 });
    timing.notePlanningShown("item-b", 5, 36);
    frames.paint(120);
    frames.paint(130);

    const displays = performance.getEntriesByName("cutfac:planning:display", "measure");

    const forB = displays.filter((entry) => entryDetail(entry).item === "item-b");

    expect(displays).toHaveLength(2);
    expect(forB).toHaveLength(1);
    expect(forB[0]?.startTime).toBe(markB?.startTime);
    expect(forB[0]?.duration).toBe(130 - (markB?.startTime ?? 0));
    expect(entryDetail(forB[0])).toEqual({ item: "item-b", revision: 5, nodes: 36 });
  } finally {
    performance.clearMarks();
    performance.clearMeasures();
    frames.restore();
  }
});

const REQUEST_AT = Date.parse("2026-12-20T08:58:36.567Z");

const isoAt = (ms: number) => new Date(ms).toISOString();

function joinFixture(events: ReadonlyArray<RunLogEvent> = []) {
  const measure = {
    item: "item-a",
    feedbackId: null,
    requestKey: null,
    revision: null,
    nodes: null,
  };

  const item: ItemTiming = {
    doc: {
      feedback: [
        {
          id: "f1",
          at: isoAt(REQUEST_AT),
          requestKey: "k1",
          resolvedAt: isoAt(REQUEST_AT + 30_000),
          run: { startedAt: isoAt(REQUEST_AT + 100), finishedAt: isoAt(REQUEST_AT + 30_500) },
        },
      ],
    },
    planning: { versions: [{ feedbackId: "f1", at: isoAt(REQUEST_AT) }] },
  };

  const page: PageTiming = {
    timeOrigin: REQUEST_AT - 1_000,
    marks: [],
    measures: [
      {
        ...measure,
        name: "cutfac:planning:intake",
        startTime: 1_000,
        duration: 5,
        feedbackId: "f1",
        requestKey: "k1",
      },
      {
        ...measure,
        name: "cutfac:planning:display",
        startTime: 31_200,
        duration: 30,
        revision: 2,
        nodes: 36,
      },
    ],
  };

  return joinTiming({ itemId: "item-a", item, page, events, feedback: undefined });
}

test("planning join measures model from resolvedAt when a version carries the request time", () => {
  const row = joinFixture().requests[0];

  expect(row?.versionRequestedAt).toBe(isoAt(REQUEST_AT));
  expect(row?.savedAtMs).toBe(REQUEST_AT + 30_000);
  expect(row?.modelMs).toBe(30_000);
  expect(row?.displayMs).toBe(30);
  expect(row?.displayCheckMs).toBe(230);
});

test("planning join counts the first text or tool output, not the run start event", () => {
  const log = [
    `${isoAt(REQUEST_AT + 200)} data: {"type":"start","subject":"f1"}`,
    `${isoAt(REQUEST_AT + 2_500)} data: {"type":"text","text":"working"}`,
    `${isoAt(REQUEST_AT + 3_000)} data: {"type":"tool","name":"get_item"}`,
  ].join("\n");

  const row = joinFixture(parseRunLog(log)).requests[0];

  expect(row?.firstOutputMs).toBe(2_500);
  expect(row?.firstOutputAtMs).toBe(REQUEST_AT + 2_500);
});

test("planning timing records nothing and schedules no frames when disabled", () => {
  const frames = frameStubs();

  try {
    performance.clearMarks();
    performance.clearMeasures();

    const timing = createPlanningTiming(() => false);

    expect(timing.startPlanningSend()).toBe(0);
    timing.notePlanningFlushed(0);
    timing.notePlanningAccepted(0, { feedbackId: "f1", requestKey: "k1" });
    timing.notePlanningBook("item-a", { revision: 1, versions: [] });
    timing.notePlanningReceived("item-a", 1);
    timing.notePlanningShown("item-a", 1, 4);
    timing.noteCanvasEdit();
    timing.clearCanvasEdit();
    timing.noteCanvasCommitted(4);
    timing.noteCanvasEdit();
    timing.noteCanvasCommitted(4);
    timing.clearCanvasEdit();

    expect(frames.scheduled()).toBe(0);
    expect(
      performance.getEntries().filter((entry) => entry.name.startsWith("cutfac:")),
    ).toHaveLength(0);
  } finally {
    performance.clearMarks();
    performance.clearMeasures();
    frames.restore();
  }
});
