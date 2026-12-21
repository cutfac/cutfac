import { expect, test } from "bun:test";

import {
  FIGURE_FONT,
  DEFAULT_FIGURE_STYLE as style,
  type BindBox,
  type FigureGeom,
  type FrameSpace,
} from "../src/core/figureModel.ts";
import { NO_MODIFIERS, type Modifiers } from "../web/src/components/editor/figures/figure-input.ts";
import { moveFigures } from "../web/src/components/editor/figures/figure-move.ts";
import { resizeFigures } from "../web/src/components/editor/figures/figure-resize.ts";
import { lookupOf } from "../web/src/components/editor/figures/figure-resolve.ts";
import {
  beginDrawing,
  beginEnd,
  finishSession,
  stepSession,
  type GestureEnv,
  type GestureSpace,
  type Sample,
  type Session,
} from "../web/src/components/editor/figures/figure-session.ts";

const note: BindBox = {
  target: { item: "note" },
  x: 200,
  y: 0,
  w: 100,
  h: 100,
  outline: "roundrect",
};

const other: BindBox = {
  target: { item: "other" },
  x: 200,
  y: 300,
  w: 100,
  h: 100,
  outline: "rect",
};

function surface(
  figures: readonly FigureGeom[],
  targets: readonly BindBox[] = [],
  frame?: FrameSpace,
): GestureSpace {
  return {
    key: frame === undefined ? { kind: "canvas" } : { kind: "cut", shotId: "shot" },
    scale: 1,
    frame,
    figures,
    targets,
    stored: new Map(),
    items: new Map(),
    toSpace: (client) => client,
  };
}

function environment(): GestureEnv {
  let count = 0;

  return {
    snapping: false,
    measure: undefined,
    newId: () => {
      count += 1;

      return `new-${count}`;
    },
  };
}

const at = (x: number, y: number, mods: Partial<Modifiers> = {}, time = 0): Sample => ({
  client: { x, y },
  mods: { ...NO_MODIFIERS, ...mods },
  time,
});

function draw(
  tool: "rect" | "ellipse" | "arrow" | "line",
  space: GestureSpace,
  path: readonly Sample[],
) {
  const env = environment();
  const [first, ...rest] = path;

  if (first === undefined) throw new Error("A drawing needs a press");
  let session = beginDrawing(space, tool, first, env, style);

  for (const sample of rest) session = stepSession(session, sample, space, env).session;

  return finishSession(session, rest.at(-1) ?? first, space, env);
}

const created = (outcome: ReturnType<typeof finishSession>) =>
  outcome.kind === "create" ? outcome.geom : undefined;

test("a rectangle click under 4 screen px gets the default size centered on the press", () => {
  expect(created(draw("rect", surface([]), [at(100, 100), at(102, 101)]))).toEqual({
    id: "new-1",
    kind: "rect",
    style,
    x: 20,
    y: 40,
    w: 160,
    h: 120,
  });

  const frame = { width: 240, height: 120 };

  expect(
    created(draw("ellipse", surface([], [], frame), [at(120, 60), at(121, 60)])),
  ).toMatchObject({
    x: 120 - 36,
    y: 60 - 18,
    w: 72,
    h: 36,
  });
});

test("dragging up and left draws from the press point, Shift squares it and Alt grows it from the center", () => {
  const space = surface([]);
  const path = [at(100, 100), at(70, 90), at(40, 60)];

  expect(created(draw("rect", space, path))).toMatchObject({ x: 40, y: 60, w: 60, h: 40 });

  expect(created(draw("rect", space, [...path, at(40, 60, { shift: true })]))).toMatchObject({
    x: 40,
    y: 40,
    w: 60,
    h: 60,
  });

  expect(created(draw("rect", space, [...path, at(40, 60, { alt: true })]))).toMatchObject({
    x: 40,
    y: 60,
    w: 120,
    h: 80,
  });
});

test("arrows and lines need a drag: a click creates nothing", () => {
  expect(draw("arrow", surface([]), [at(0, 0), at(2, 2)])).toEqual({ kind: "none" });
  expect(draw("line", surface([]), [at(0, 0), at(3, 0)])).toEqual({ kind: "none" });
});

test("an arrow released over a note binds to its center, and holding ⌘ leaves the end free", () => {
  const space = surface([], [note]);
  const bound = created(draw("arrow", space, [at(0, 50), at(100, 50), at(230, 60)]));

  expect(bound).toMatchObject({ kind: "arrow", start: { point: { x: 0, y: 50 } } });
  expect(bound?.kind === "arrow" && bound.start.bind).toBe(undefined);
  expect(bound?.kind === "arrow" && bound.end.bind).toEqual({ target: { item: "note" } });

  const free = created(draw("arrow", space, [at(0, 50), at(100, 50), at(230, 60, { mod: true })]));

  expect(free?.kind === "arrow" && free.end).toEqual({ point: { x: 230, y: 60 } });
});

test("an arrow end that enters its target slowly keeps the pointed spot, unless it is near the center", () => {
  const space = surface([], [note]);
  const slow = [at(0, 20), at(150, 20, {}, 0), at(198, 20, {}, 1000), at(210, 20, {}, 1100)];
  const aimed = created(draw("arrow", space, slow));

  expect(aimed?.kind === "arrow" && aimed.end.bind?.anchor).toEqual({ x: 0.1, y: 0.2 });

  const centered = created(draw("arrow", space, [...slow, at(252, 48, {}, 1200)]));

  expect(centered?.kind === "arrow" && centered.end.bind).toEqual({ target: { item: "note" } });
});

const arrow: Extract<FigureGeom, { kind: "arrow" }> = {
  id: "arrow",
  kind: "arrow",
  style,
  bend: 0,
  start: { point: { x: 0, y: 50 } },
  end: { point: { x: 194, y: 50 }, bind: { target: { item: "note" } } },
};

function dragEnd(path: readonly Sample[], targets: readonly BindBox[]) {
  const space = surface([arrow], targets);
  const env = environment();
  const [first, ...rest] = path;

  if (first === undefined) throw new Error("A drag needs a press");
  let session = beginEnd(arrow, "end", { origin: first.client, start: first.client });

  for (const sample of rest) session = stepSession(session, sample, space, env).session;

  const outcome = finishSession(session, rest.at(-1) ?? first, space, env);

  return outcome.kind === "change" ? outcome.figures[0] : undefined;
}

test("dragging a bound end off its target frees it, and onto another target rebinds it", () => {
  const freed = dragEnd([at(194, 50), at(400, 50), at(500, 50)], [note, other]);

  expect(freed?.kind === "arrow" && freed.end).toEqual({ point: { x: 500, y: 50 } });

  const rebound = dragEnd([at(194, 50), at(240, 200), at(250, 350)], [note, other]);

  expect(rebound?.kind === "arrow" && rebound.end.bind).toEqual({ target: { item: "other" } });
});

function moveSession(moving: readonly FigureGeom[], items: readonly string[]): Session {
  return {
    kind: "press",
    id: moving[0]?.id ?? "",
    wasSelected: true,
    toggle: false,
    moving,
    items,
    copies: new Map(),
    origin: { x: 0, y: 0 },
    start: { x: 0, y: 0 },
  };
}

function moved(session: Session, space: GestureSpace, path: readonly Sample[]) {
  const env = environment();
  let current = session;

  for (const sample of path) current = stepSession(current, sample, space, env).session;

  const outcome = finishSession(current, path.at(-1) ?? at(0, 0), space, env);

  return outcome.kind === "change" ? outcome : undefined;
}

test("moving an arrow alone keeps an end bound while it stays over its target and frees it once off", () => {
  const space = surface([arrow], [note]);
  const nudged = moved(moveSession([arrow], []), space, [at(20, 0)])?.figures[0];

  expect(nudged?.kind === "arrow" && nudged.end.bind).toEqual({
    target: { item: "note" },
    anchor: { x: 0.7, y: 0.5 },
  });

  const away = moved(moveSession([arrow], []), space, [at(200, 0)])?.figures[0];

  expect(away?.kind === "arrow" && away.end.bind).toBe(undefined);
  expect(away?.kind === "arrow" && away.end.point.x).toBeLessThan(400);
});

test("an arrow moved together with its target stays bound, and the target moves along", () => {
  const space = surface([arrow], [note]);
  const change = moved(moveSession([arrow], ["note"]), space, [at(200, 40)]);
  const geom = change?.figures[0];

  expect(geom?.kind === "arrow" && geom.end.bind).toEqual({ target: { item: "note" } });
  expect(change?.items).toEqual({ ids: ["note"], dx: 200, dy: 40, copies: undefined });
});

test("Alt-drag copies the selected notes too, and an arrow tied to one follows its copy", () => {
  const space = surface([arrow], [note]);
  const change = moved(moveSession([arrow], ["note"]), space, [at(50, 0, { alt: true })]);
  const [copy] = change?.figures ?? [];
  const noteCopy = change?.items?.copies?.get("note") ?? "";

  expect(change?.items).toMatchObject({ ids: ["note"], dx: 50, dy: 0 });
  expect(noteCopy).not.toBe("note");
  expect(copy?.kind === "arrow" && copy.end).toEqual({
    point: { x: 244, y: 50 },
    bind: { target: { item: noteCopy } },
  });

  expect(change?.select).toEqual([copy?.id ?? "", noteCopy]);
});

test("Alt-drag moves copies with new ids, rebinding a copied arrow to the copied box", () => {
  const box: FigureGeom = { id: "box", kind: "rect", style, x: 200, y: 0, w: 100, h: 100 };
  const tied = { ...arrow, end: { point: { x: 194, y: 50 }, bind: { target: { item: "box" } } } };
  const space = surface([box, tied]);
  const change = moved(moveSession([box, tied], []), space, [at(50, 0, { alt: true })]);
  const [copyBox, copyArrow] = change?.figures ?? [];
  const boxCopy = copyBox?.id ?? "";
  const copies = [boxCopy, copyArrow?.id ?? ""];

  expect(copies).not.toContain("box");
  expect(copies).not.toContain("arrow");
  expect(copyArrow?.kind === "arrow" && copyArrow.end.bind?.target).toEqual({ item: boxCopy });
  expect(change?.select).toEqual(copies);

  const released = moved(moveSession([box, tied], []), space, [
    at(50, 0, { alt: true }),
    at(60, 0),
  ]);

  expect(released?.figures.map((geom) => geom.id)).toEqual(["box", "arrow"]);
  expect(released?.select).toBe(undefined);
});

test("a figure moved inside a cut keeps a tenth of itself in the picture", () => {
  const box: FigureGeom = { id: "box", kind: "rect", style, x: 200, y: 10, w: 40, h: 20 };
  const frame = { width: 240, height: 120 };
  const change = moved(moveSession([box], []), surface([box], [], frame), [at(300, -100)]);

  expect(change?.figures[0]).toMatchObject({ x: 236, y: -18 });
});

test("resizing past the opposite edge flips the box instead of giving it a negative size", () => {
  const box: FigureGeom = { id: "box", kind: "rect", style, x: 0, y: 0, w: 100, h: 50 };

  const [flipped] = resizeFigures({
    figures: [box],
    handle: "e",
    from: { x: 0, y: 0, w: 100, h: 50 },
    delta: { x: -150, y: 0 },
    mods: NO_MODIFIERS,
    minText: 1,
  });

  expect(flipped).toMatchObject({ x: -50, y: 0, w: 50, h: 50 });
});

test("a text squeezed from its right edge stops at one full character instead of flipping", () => {
  const text: FigureGeom = { id: "text", kind: "text", style, x: 10, y: 10, text: "가나다" };
  const space = surface([text]);

  const squeeze: Session = {
    kind: "resize",
    handle: "e",
    figures: [text],
    from: { x: 10, y: 10, w: 60, h: 23.4 },
    dragging: false,
    origin: { x: 0, y: 0 },
    start: { x: 0, y: 0 },
  };

  const outcome = finishSession(squeeze, at(-1000, 400), space, environment());
  const [narrow] = outcome.kind === "change" ? outcome.figures : [];

  expect(narrow).toMatchObject({ kind: "text", x: 10, y: 10 });
  expect(narrow?.kind === "text" && narrow.w).toBeGreaterThanOrEqual(FIGURE_FONT.m);
});

test("a group moved inside a cut keeps every member visible, not just the group's bounds", () => {
  const near: FigureGeom = { id: "near", kind: "rect", style, x: 10, y: 10, w: 20, h: 20 };
  const far: FigureGeom = { id: "far", kind: "rect", style, x: 200, y: 10, w: 20, h: 20 };
  const frame = { width: 240, height: 120 };
  const space = surface([near, far], [], frame);
  const change = moved(moveSession([near, far], []), space, [at(-300, 0)]);

  expect(change?.figures.map((geom) => geom.kind === "rect" && geom.x)).toEqual([-18, 172]);
});

test("Shift keeps a move on one axis even when snapping would pull the other", () => {
  const box: FigureGeom = { id: "box", kind: "rect", style, x: 0, y: 0, w: 100, h: 100 };

  const result = moveFigures({
    figures: [box],
    delta: { x: 100, y: 3 },
    mods: { ...NO_MODIFIERS, shift: true },
    snapping: true,
    scale: 1,
    others: [{ x: 500, y: 5, w: 100, h: 100 }],
    frame: undefined,
    lookup: lookupOf([]),
    items: new Set(),
    copies: new Map(),
  });

  expect(result.delta).toEqual({ x: 100, y: 0 });
  expect(result.guides.filter((guide) => guide.axis === "y")).toEqual([]);
});
