import { expect, test } from "bun:test";

import { Option } from "effect";
import { createActor } from "xstate";

import type { CutFigure } from "../src/core/cutFigure.ts";
import { figurePromptPlacement } from "../web/src/components/editor/figure-prompt-place.ts";
import { storyMachine } from "../web/src/lib/story-machine.ts";
import { followShots } from "../web/src/lib/storyboard.ts";
import { shotOf } from "./adoptionFixtures.ts";

const region = { x: 0.1, y: 0.1, w: 0.4, h: 0.4 };

const cut = { selected: [1] as const, shotIds: ["s1"], region };

const rect = (id: string): CutFigure => ({ id, kind: "rect", x: 0.1, y: 0.1, w: 0.3, h: 0.3 });

test("selected figures keep their own prompt, whatever order they were picked in", () => {
  const actor = createActor(storyMachine).start();
  const context = () => actor.getSnapshot().context;

  try {
    actor.send({ type: "select", items: ["note"] });
    actor.send({ type: "select", target: { ...cut, figures: ["a", "b"] }, items: [] });
    expect(context().items).toEqual([]);
    actor.send({ type: "write", text: "Make these red" });
    actor.send({ type: "select", target: cut, items: [] });
    expect(context().text).toBe("");
    actor.send({ type: "select", target: { ...cut, figures: ["b", "a"] }, items: [] });
    expect(context().text).toBe("Make these red");
  } finally {
    actor.stop();
  }
});

test("a figure prompt that cannot pan stays inside the pane: below, else above, else pinned", () => {
  const pane = { paneHeight: 600, barHeight: 32, promptHeight: 48, gap: 10 };

  const place = (selectionTop: number, selectionBottom: number) =>
    figurePromptPlacement({ ...pane, selectionTop, selectionBottom });

  expect(place(200, 300)).toEqual({ barTop: 158, promptTop: 310 });
  expect(place(460, 580)).toEqual({ barTop: 360, promptTop: 402 });
  expect(place(20, 580)).toEqual({ barTop: 510, promptTop: 552 });
});

test("selected figures follow their cut and keep only those it still holds", () => {
  const target = { ...cut, figures: ["a", "b"] as const };
  const moved = [shotOf("s0", 1), { ...shotOf("s1", 1), figures: [rect("b")] }];
  const followed = Option.getOrThrow(followShots(moved, target));

  expect([followed.selected, followed.figures]).toEqual([[2], ["b"]]);
  expect(Option.getOrThrow(followShots([shotOf("s1", 1)], target)).figures).toBeUndefined();
});
