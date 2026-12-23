import { describe, expect, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import { canvasLookup } from "../src/core/canvasLayout.ts";
import { canvasFigureToGeom } from "../src/core/figureAdapt.ts";
import { resolveConnector } from "../src/core/figureGeometry.ts";
import { CUT_FRAME_WIDTH } from "../src/core/figureModel.ts";
import type { CanvasItem } from "../src/core/planningCanvas.ts";
import { figureCommands } from "../web/src/components/editor/figures/figure-commands.ts";
import { HANDLE_SIZE } from "../web/src/components/editor/figures/figure-input.ts";
import { labelLayout } from "../web/src/components/editor/figures/figure-label.ts";
import {
  FigureGraphic,
  FigureMotionLabels,
} from "../web/src/components/editor/figures/figure-view.tsx";
import { cutBoard } from "./canvasHistorySupport.ts";
import { installFakeWindow, main, type FakeElement } from "./canvasWindowDom.ts";
import { renderEnglish } from "./renderEnglish.ts";

installFakeWindow();

const arrow = {
  kind: "arrow",
  id: "pan",
  x: 0,
  y: 0,
  start: { x: 0, y: 0 },
  end: { x: 240, y: 0 },
} as const;

const cut = { kind: "arrow", id: "move", start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } } as const;

const box = { kind: "rect", id: "box", x: 0, y: 0, w: 60, h: 30 } as const;

const line = {
  kind: "line",
  id: "line",
  x: 0,
  y: 40,
  start: { x: 0, y: 0 },
  end: { x: 80, y: 0 },
} as const;

const text = { kind: "text", id: "text", x: 0, y: 80, text: "Caption" } as const;

function commands(board: ReturnType<typeof cutBoard>, ids: readonly string[], inCut = false) {
  const { canvas, cuts, plan } = board;
  const { items } = canvas.view();

  return figureCommands({
    items,
    selection: inCut
      ? { items: [], target: { selected: [1], shotIds: ["s1"], figures: ["move"] } }
      : { items: ids, target: undefined },
    plan: plan(),
    locked: false,
    layoutLocked: false,
    lookup: canvasLookup(items),
    visible: () => ({ x: 0, y: 0, w: 500, h: 500 }),
    notify: (reason) => {
      throw new Error(reason);
    },
    select: () => {},
    commitCanvas: canvas.history.commit,
    updateShot: cuts.update,
  });
}

test("arrow motion edits undo and redo cleanly on the canvas and in a cut", async () => {
  const board = cutBoard([arrow, { ...arrow, id: "other" }, box]);
  const { canvas, cuts, plan } = board;

  cuts.apply("s1", [{ ...cut }]);
  const current = () => plan().shots[0]?.figures?.[0];

  commands(board, ["pan"]).motion("camera");
  await canvas.transactions.wait();
  expect(canvas.item("pan")).toMatchObject({ motion: "camera" });
  expect(canvas.item("other")).not.toHaveProperty("motion");

  commands(board, ["pan"]).motion("camera");
  await canvas.transactions.wait();
  expect(canvas.requests).toHaveLength(1);

  commands(board, ["pan", "box"]).motion("subject");
  await canvas.transactions.wait();
  expect(canvas.item("pan")).toMatchObject({ motion: "camera" });
  expect(canvas.requests).toHaveLength(1);

  commands(board, [], true).motion("entrance");
  expect(current()).toMatchObject({ motion: "entrance" });

  await canvas.history.undo();
  expect(current()).toStrictEqual(cut);
  await canvas.history.undo();
  expect(canvas.item("pan")).not.toHaveProperty("motion");
  await canvas.history.redo();
  expect(canvas.item("pan")).toMatchObject({ motion: "camera" });
  await canvas.history.redo();
  expect(current()).toMatchObject({ motion: "entrance" });

  commands(board, [], true).motion(undefined);
  expect(current()).toStrictEqual(cut);
  await canvas.history.undo();
  expect(current()).toMatchObject({ motion: "entrance" });
});

function draw(
  fields: { motion?: "camera" | "subject" | "entrance"; text?: string },
  options: { hideText?: boolean; scale?: number } = {},
) {
  const geom = canvasFigureToGeom({ ...arrow, ...fields });

  if (geom.kind !== "arrow") throw new Error("Missing arrow");
  const resolved = resolveConnector(geom, canvasLookup([]));

  return renderEnglish(
    createElement(FigureGraphic, {
      geom,
      resolved,
      halo: "white",
      hideText: options.hideText ?? false,
      ...(options.scale !== undefined && { scale: options.scale }),
    }),
  );
}

const pill = (svg: string) => {
  const rect = svg.match(/<rect [^>]+/u)?.[0] ?? "";
  const y = Number(rect.match(/ y="([^"]+)"/u)?.[1]);
  const height = Number(rect.match(/ height="([^"]+)"/u)?.[1]);

  return { y, bottom: y + height };
};

const badgeBox = (svg: string) => {
  const rect = svg.match(/<rect [^>]+/u)?.[0] ?? "";

  const field = (name: string) => Number(rect.match(new RegExp(` ${name}="([^"]+)"`, "u"))?.[1]);

  return { x: field("x"), y: field("y"), width: field("width"), height: field("height") };
};

const boxesOverlap = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

test("motion pills clear the bend handle and sit above visible arrow labels", () => {
  expect(draw({})).not.toContain("data-arrow-motion");
  const plain = draw({ motion: "camera" });
  expect(plain).toContain('data-arrow-motion="camera"');
  expect(plain).toContain(">Camera</text>");
  expect(plain).not.toContain("--figure-cut-halo");
  const labeled = draw({ motion: "camera", text: "Pan left" });
  expect(labeled).toContain(">Pan left</tspan>");
  expect(pill(plain).bottom).toBeLessThanOrEqual(arrow.y - 10);
  expect(pill(labeled).bottom).toBeLessThanOrEqual(
    Number(labeled.match(/<text x="[^"]+" y="([^"]+)"/u)?.[1]) - 4,
  );
});

test("an upward 60-unit arrow at normal zoom clears its arrowhead and shaft with the motion badge", () => {
  const upright = {
    kind: "arrow",
    id: "rise",
    x: 0,
    y: 0,
    start: { x: 0, y: 60 },
    end: { x: 0, y: 0 },
    motion: "camera",
  } as const;

  const geom = canvasFigureToGeom(upright);

  if (geom.kind !== "arrow") throw new Error("Missing upward arrow");
  const resolved = resolveConnector(geom, canvasLookup([]));
  const head = resolved.head;

  if (head === undefined) throw new Error("Missing arrowhead");

  const svg = renderEnglish(
    createElement(FigureGraphic, { geom, resolved, halo: "white", hideText: false }),
  );

  expect(svg).toContain('data-arrow-motion="camera"');

  const bounds = badgeBox(svg);
  const badge = { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height };
  const headXs = [head.left.x, head.tip.x, head.right.x];
  const headYs = [head.left.y, head.tip.y, head.right.y];

  const headBox = {
    x: Math.min(...headXs),
    y: Math.min(...headYs),
    w: Math.max(...headXs) - Math.min(...headXs),
    h: Math.max(...headYs) - Math.min(...headYs),
  };

  const shaft = {
    x: Math.min(resolved.start.x, resolved.end.x),
    y: Math.min(resolved.start.y, resolved.end.y),
    w: Math.abs(resolved.end.x - resolved.start.x),
    h: Math.abs(resolved.end.y - resolved.start.y),
  };

  expect(boxesOverlap(badge, headBox)).toBe(false);
  expect(boxesOverlap(badge, shaft)).toBe(false);
});

test("an upward arrow with a long label keeps its fitted cut badge clear of the label", async () => {
  const { CutFiguresView } =
    await import("../web/src/components/editor/figures/cut-figures-view.tsx");

  const label = "Across the entire room";

  const figure = {
    kind: "arrow",
    id: "rise",
    start: { x: 150 / 240, y: 94 / 128 },
    end: { x: 150 / 240, y: 34 / 128 },
    text: label,
    motion: "camera",
  } as const;

  const svg = renderEnglish(createElement(CutFiguresView, { ratio: 240 / 128, figures: [figure] }));

  const geom = canvasFigureToGeom({
    kind: "arrow",
    id: "rise",
    x: 0,
    y: 0,
    start: { x: 150, y: 94 },
    end: { x: 150, y: 34 },
    text: label,
    motion: "camera",
  });

  if (geom.kind !== "arrow") throw new Error("Missing upward arrow");

  const resolved = resolveConnector(geom, canvasLookup([]));
  const layout = labelLayout(geom, resolved);
  const bounds = badgeBox(svg);
  const badgeRect = { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height };
  const labelRect = { x: layout.x, y: layout.y, w: layout.w, h: layout.h };

  expect(svg).toContain('data-arrow-motion="camera"');
  expect(boxesOverlap(badgeRect, labelRect)).toBe(false);
});

test("live text editing hides the motion badge on single-line and multiline arrow labels", () => {
  for (const label of ["Pan left", "Pan left\nTilt up"]) {
    const editing = draw({ motion: "camera", text: label }, { hideText: true });

    expect(editing).not.toContain("data-arrow-motion");
    expect(editing).not.toContain(">Camera</text>");

    const shown = draw({ motion: "camera", text: label });
    const labelTop = Number(shown.match(/<text x="[^"]+" y="([^"]+)"/u)?.[1]);

    expect(shown).toContain('data-arrow-motion="camera"');
    expect(pill(shown).bottom).toBeLessThanOrEqual(labelTop - 4);
  }
});

test("a motion badge clears the screen-sized bend handle further at low zoom", () => {
  const scale = 0.25;
  const normal = pill(draw({ motion: "camera" }));
  const zoomedOut = pill(draw({ motion: "camera" }, { scale }));

  expect(normal.bottom).toBe(-(12 + 4));
  expect(zoomedOut.bottom).toBeLessThan(normal.bottom);
  expect(zoomedOut.bottom).toBeLessThanOrEqual(-(HANDLE_SIZE * 1.75) / (2 * 1.25 * scale));
});

test("cut motion pills flip below the handle or label near the top and retain their halo", async () => {
  const { CutFiguresView } =
    await import("../web/src/components/editor/figures/cut-figures-view.tsx");

  const preview = (y: number, label: string) =>
    renderEnglish(
      createElement(CutFiguresView, {
        ratio: 16 / 9,
        figures: [
          { ...cut, start: { x: 0, y }, end: { x: 1, y }, text: label, motion: "entrance" },
        ],
      }),
    );

  const plain = preview(0, "");
  expect(pill(plain).y).toBeGreaterThanOrEqual(10);
  const labeled = preview(0, "Enter");
  const labelTop = Number(labeled.match(/<text x="[^"]+" y="([^"]+)"/u)?.[1]);
  expect(pill(labeled).y).toBeGreaterThanOrEqual(-labelTop + 4);

  const roomy = preview(0.5, "Enter");
  expect(pill(roomy).bottom).toBeLessThanOrEqual(
    Number(roomy.match(/<text x="[^"]+" y="([^"]+)"/u)?.[1]) - 4,
  );

  const badge = labeled.split('data-arrow-motion="entrance"')[1];
  expect(badge).toContain("--figure-cut-halo");
  expect(badge).toContain(">Entrance</text>");
});

test("a cut motion badge flips below a near-top arrow and clamps inside the side edges", async () => {
  const { CutFiguresView } =
    await import("../web/src/components/editor/figures/cut-figures-view.tsx");

  const frame = { width: CUT_FRAME_WIDTH, height: 240 / (16 / 9) };

  const render = (start: number, end: number, y: number) =>
    renderEnglish(
      createElement(CutFiguresView, {
        ratio: 16 / 9,
        figures: [
          {
            kind: "arrow",
            id: "edge",
            start: { x: start, y },
            end: { x: end, y },
            motion: "camera",
          },
        ],
      }),
    );

  const top = badgeBox(render(0, 0.2, 0));
  expect(top.y).toBeGreaterThan(0);
  expect(top.y + top.height).toBeLessThanOrEqual(frame.height);

  const left = badgeBox(render(0, 0.1, 0.5));
  expect(left.x).toBeGreaterThanOrEqual(0);

  const right = badgeBox(render(0.9, 1, 0.5));
  expect(right.x + right.width).toBeLessThanOrEqual(frame.width);
});

test("a motion badge uses the labels its figure space provides", () => {
  const geom = canvasFigureToGeom({ ...arrow, motion: "camera" });

  if (geom.kind !== "arrow") throw new Error("Missing arrow");
  const resolved = resolveConnector(geom, canvasLookup([]));

  const markup = renderToStaticMarkup(
    createElement(
      FigureMotionLabels,
      { value: { camera: "카메라", subject: "피사체", entrance: "등장" } },
      createElement(FigureGraphic, { geom, resolved, halo: "white", hideText: false }),
    ),
  );

  expect(markup).toContain('data-arrow-motion="camera"');
  expect(markup).toContain(">카메라</text>");
});

function button(row: FakeElement | undefined, title: string) {
  return row?.children.find((node) => node.getAttribute("title") === title);
}

describe("motion controls", () => {
  test("only an arrow selection offers motion, and pressing the same option again removes it", async () => {
    const { StylePanel } = await import("../web/src/components/editor/figures/style-panel.tsx");
    const items: CanvasItem[] = [arrow, { ...arrow, id: "second" }, box, line, text];
    const board = cutBoard(items);
    const host = main.document.body.appendChild(main.document.createElement("div"));
    const container: Pick<Element, "nodeType"> = host;
    // SAFETY: React only uses the node methods the fake DOM implements.
    const root = createRoot(container as Element);

    async function select(...ids: string[]) {
      const edit = commands(board, ids);
      await act(async () => root.render(createElement(StylePanel, { edit, space: "canvas" })));

      return host.children[0]?.children.find(
        (node) => node.getAttribute("data-figure-style") === "motion",
      );
    }

    async function click(target: FakeElement) {
      const event = new Event("click", { bubbles: true });
      Object.defineProperty(event, "target", { value: target });

      await act(async () => {
        host.dispatchEvent(event);
        await board.canvas.transactions.wait();
      });
    }

    try {
      for (const ids of [[], ["box"], ["line"], ["text"], ["pan", "box"]])
        expect(await select(...ids)).toBeUndefined();

      const row = await select("pan", "second");
      expect(row?.children.map((node) => node.textContent)).toEqual([
        "Camera",
        "Subject",
        "Entrance",
      ]);
      const camera = button(row, "Camera");
      expect(camera?.getAttribute("type")).toBe("button");
      expect(camera?.getAttribute("aria-pressed")).toBe("false");
      expect(camera?.getAttribute("class")).not.toContain("cursor-pointer");

      await click(camera!);

      for (const id of ["pan", "second"])
        expect(board.canvas.item(id)).toMatchObject({ motion: "camera" });
      expect(button(await select("pan", "second"), "Camera")?.getAttribute("aria-pressed")).toBe(
        "true",
      );

      await click(button(await select("pan", "second"), "Camera")!);

      for (const id of ["pan", "second"])
        expect(board.canvas.item(id)).not.toHaveProperty("motion");
      expect(button(await select("pan", "second"), "Camera")?.getAttribute("aria-pressed")).toBe(
        "false",
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
