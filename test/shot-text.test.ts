import { expect, test } from "bun:test";

import { shotHeadline } from "../web/src/lib/shot-text.ts";

test("a cut keeps its purpose as its headline after its line is filled in", () => {
  const shot = {
    seconds: 3,
    sketch: "🌙",
    visual: "달이 간판에 내려앉는다",
    purpose: "달을 간판에 걸다",
    line: "(대사 없음 · 오르골만)",
  };

  expect(shotHeadline(shot)).toBe("달을 간판에 걸다");
  expect(shotHeadline({ ...shot, purpose: "  " })).toBe("달이 간판에 내려앉는다");
});
