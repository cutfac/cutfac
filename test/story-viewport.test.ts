import { expect, test } from "bun:test";

import { viewportSelection } from "../web/src/components/editor/viewport-selection.ts";

const shots = [
  { id: "shot:a", number: 1 },
  { id: "shot:b", number: 2 },
];

const nodeIds = ["row:row-1", "shot:a", "shot:b", "free:note-1", "free:ref-1"];

test("viewport selection covers selected cuts and canvas items, with cuts alone driving the fit", () => {
  const cutsOnly = viewportSelection(shots, { selected: [2] }, [], nodeIds);
  expect(cutsOnly).toEqual({ cuts: ["shot:b"], anchor: ["shot:b"] });

  const noteOnly = viewportSelection(shots, undefined, ["note-1"], nodeIds);
  expect(noteOnly).toEqual({ cuts: [], anchor: ["free:note-1"] });

  const rowOnly = viewportSelection(shots, undefined, ["row-1"], nodeIds);
  expect(rowOnly).toEqual({ cuts: [], anchor: ["row:row-1"] });

  const mixed = viewportSelection(shots, { selected: [1] }, ["note-1", "row-1"], nodeIds);
  expect(mixed).toEqual({
    cuts: ["shot:a"],
    anchor: ["shot:a", "row:row-1", "free:note-1"],
  });
});
