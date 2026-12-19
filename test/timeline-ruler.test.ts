import { describe, expect, test } from "bun:test";

import { formatEdge } from "../web/src/lib/time.ts";
import { rulerLabels } from "../web/src/lib/timeline-ruler.ts";
import type { TimelineWindow } from "../web/src/lib/timeline-window.ts";

const minGap = (view: TimelineWindow, width: number) => {
  const labels = rulerLabels(view, width);
  const duration = view.end - view.start;

  return labels.slice(1).reduce((smallest, label, index) => {
    const previous = labels[index]!;
    const px = ((label.at - previous.at) / duration) * width;

    return Math.min(smallest, px);
  }, Number.POSITIVE_INFINITY);
};

describe("timeline ruler labels", () => {
  test("a 19 second timeline shows whole seconds, formatted like the rest of the editor", () => {
    const view = { start: 0, end: 19 };
    const labels = rulerLabels(view, 1000);

    expect(labels.map((label) => label.text)).toEqual(
      Array.from({ length: 10 }, (_, index) => formatEdge(index * 2)),
    );
    expect(labels.every((label) => label.text === formatEdge(label.at))).toBeTrue();
  });

  test("labels step down below a second when zoomed in and spread out on a narrow ruler", () => {
    const zoomed = rulerLabels({ start: 2, end: 3.5 }, 1000);

    expect(zoomed.map((label) => label.text)).toContain("0:02.5");
    expect(zoomed.map((label) => label.text)).not.toContain("0:02.25");

    const narrow = rulerLabels({ start: 0, end: 19 }, 400);

    expect(narrow.map((label) => label.text)).toEqual(["0:00.0", "0:05.0", "0:10.0", "0:15.0"]);
  });

  test("labels never sit closer than a readable label at any width or zoom", () => {
    const views: TimelineWindow[] = [
      { start: 0, end: 19 },
      { start: 2, end: 3.5 },
      { start: 0, end: 600 },
    ];

    for (const view of views) {
      for (const width of [360, 640, 1000, 1600]) {
        const labels = rulerLabels(view, width);

        expect(labels.length).toBeGreaterThan(0);
        expect(minGap(view, width)).toBeGreaterThanOrEqual(48);

        for (const label of labels) {
          expect(label.at).toBeGreaterThanOrEqual(view.start);
          expect(label.at).toBeLessThanOrEqual(view.end);
        }
      }
    }
  });

  test("no labels are drawn for an empty window or before the ruler has a width", () => {
    expect(rulerLabels({ start: 0, end: 0 }, 800)).toEqual([]);
    expect(rulerLabels({ start: 0, end: 19 }, 0)).toEqual([]);
  });
});
