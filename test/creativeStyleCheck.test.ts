import { expect, test } from "bun:test";

import { creativeInstructions, type CreativeRequest } from "../src/core/creative.ts";
import type { StyleFrame } from "../src/core/styleFrame.ts";

const frame: StyleFrame = {
  width: 180,
  height: 320,
  background: "#162031",
  layers: [
    {
      kind: "image",
      id: "sky",
      src: `history/compositions/assets/${"a".repeat(64)}.png`,
      x: 90,
      y: 160,
      width: 180,
      height: 320,
    },
  ],
};

const produce: CreativeRequest = {
  kind: "produce",
  base: "v1",
  row: "main",
  plan: {
    title: "Harbor",
    why: "Quiet",
    shots: [
      {
        id: "open",
        seconds: 2,
        sketch: "",
        visual: "Wide pier at dawn",
        line: "",
        purpose: "Set the place",
        frame,
      },
    ],
  },
};

const cases: ReadonlyArray<{ name: string; request: CreativeRequest }> = [
  { name: "a production", request: produce },
  {
    name: "an adoption",
    request: { ...produce, adopt: { shots: ["open"], revision: "r1" } },
  },
];

for (const { name, request } of cases) {
  test(`${name} with style frames leaves the frame comparison to check_style_frames after rendering`, () => {
    const prompt = creativeInstructions(request, "English").join("\n");
    const render = prompt.indexOf("Render the resulting revision");

    expect(render).toBeGreaterThan(-1);
    expect(prompt.indexOf("check_style_frames")).toBeGreaterThan(render);
    expect(prompt).not.toMatch(/approved pose|Keep paired layers aligned/);
  });
}
