import { expect, test } from "bun:test";

import { Option } from "effect";

import type { Scene } from "../src/core/composition.ts";
import { bestFrame, checkShot } from "../src/core/styleFrameCheck.ts";
import { block, film, frame, image, picture, shot, styleSrc } from "./styleFrameFixtures.ts";

test("a user-chosen representative frame is kept while a later break still reports apart", () => {
  const style = frame([
    image("orb", 693, 725, 510, 510, "a"),
    image("crust", 693, 725, 510, 510, "b"),
  ]);

  const target = shot("shot-5", style);

  const source = film([
    {
      id: "shot-5",
      frames: 90,
      background: "#101943",
      layers: [
        picture("orb", 693, 725, 510, 510, { from: 0, until: 60 }),
        picture("orb-late", 693, 725, 720, 720, { originId: "orb", from: 60, until: 90 }),
        picture("crust", 693, 725, 510, 510, { src: styleSrc("b") }),
      ],
    },
  ]);

  const picked = Option.getOrThrow(bestFrame(source, "shot-5", style));

  expect(picked).toBe(59);

  const check = checkShot(source, target, 5, picked, "user");
  const orb = check.layers.find((layer) => layer.layer === "orb");
  const crust = check.layers.find((layer) => layer.layer === "crust");

  expect(check.frame).toBe(59);
  expect(check.state).toBe("differs");
  expect(orb?.issues).toContain("apart");
  expect(crust?.issues).toContain("apart");
  expect(orb?.apartFrom).toContain("crust");
  expect(orb?.apartAt).toEqual({ frame: 60, time: 2 });
  expect(orb?.actual).toEqual({ x: 693, y: 725, width: 510, height: 510 });

  const late = checkShot(source, target, 5, 75, "user");
  const lateOrb = late.layers.find((layer) => layer.layer === "orb");

  expect(late.state).toBe("differs");
  expect(lateOrb?.issues).toContain("resized");
  expect(lateOrb?.issues).toContain("apart");
});

test("an auto-chosen frame moves to the first frame where a coinciding pair comes apart", () => {
  const style = frame([
    image("orb", 693, 725, 510, 510, "a"),
    image("crust", 693, 725, 510, 510, "b"),
  ]);

  const target = shot("shot-5", style);

  const source = film([
    {
      id: "shot-5",
      frames: 90,
      background: "#101943",
      layers: [
        picture("orb", 693, 725, 510, 510, { from: 45, until: 60 }),
        picture("orb-late", 693, 725, 720, 720, { originId: "orb", from: 60 }),
        picture("crust", 693, 725, 510, 510, { src: styleSrc("b"), from: 45 }),
      ],
    },
  ]);

  const picked = Option.getOrThrow(bestFrame(source, "shot-5", style));

  expect(picked).toBe(59);

  const check = checkShot(source, target, 5, picked, "auto");
  const orb = check.layers.find((layer) => layer.layer === "orb");

  expect(check.frame).toBe(60);
  expect(check.time).toBe(2);
  expect(check.state).toBe("differs");
  expect(orb?.issues).toContain("resized");
  expect(orb?.issues).toContain("apart");
  expect(orb?.apartAt).toEqual({ frame: 60, time: 2 });
  expect(orb?.actual).toEqual({ x: 693, y: 725, width: 720, height: 720 });

  const agent = checkShot(source, target, 5, picked, "agent");
  const agentOrb = agent.layers.find((layer) => layer.layer === "orb");

  expect(agent.frame).toBe(59);
  expect(agentOrb?.issues).toContain("apart");
  expect(agentOrb?.issues).not.toContain("resized");
  expect(agentOrb?.apartAt).toEqual({ frame: 60, time: 2 });
});

test("intended growth, single-layer motion, and an absent partner do not flag apart", () => {
  const style = frame([
    image("orb", 693, 725, 510, 510, "a"),
    image("crust", 693, 725, 510, 510, "b"),
  ]);

  const target = shot("shot-5", style);

  const growth: Scene = {
    id: "shot-5",
    frames: 60,
    background: "#101943",
    layers: [
      picture("orb", 693, 725, 510, 510, { until: 30 }),
      picture("orb-big", 693, 725, 720, 720, { originId: "orb", from: 30 }),
      picture("crust", 693, 725, 510, 510, { src: styleSrc("b"), until: 30 }),
      picture("crust-big", 693, 725, 720, 720, {
        src: styleSrc("b"),
        originId: "crust",
        from: 30,
      }),
    ],
  };

  expect(checkShot(film([growth]), target, 5, 20, "auto").state).toBe("matches");

  const motion: Scene = {
    id: "shot-5",
    frames: 60,
    background: "#101943",
    layers: [
      picture("orb", 725, 749, 510, 510, { toX: 693, toY: 725, from: 0, until: 60 }),
      picture("crust", 725, 749, 510, 510, {
        src: styleSrc("b"),
        toX: 693,
        toY: 725,
        from: 0,
        until: 60,
      }),
    ],
  };

  expect(checkShot(film([motion]), target, 5, 59, "auto").state).toBe("matches");

  const absent: Scene = {
    id: "shot-5",
    frames: 90,
    background: "#101943",
    layers: [
      picture("orb", 693, 725, 510, 510, { until: 30 }),
      picture("orb-big", 693, 725, 720, 720, { originId: "orb", from: 30 }),
      picture("crust", 693, 725, 510, 510, { src: styleSrc("b"), until: 30 }),
    ],
  };

  expect(checkShot(film([absent]), target, 5, 20, "auto").state).toBe("matches");
});

test("a box or another artwork under an approved layer's ID is replaced", () => {
  const style = frame([image("orb", 693, 725, 510, 510, "a")]);
  const target = shot("shot-5", style);

  const boxed: Scene = {
    id: "shot-5",
    frames: 30,
    background: "#101943",
    layers: [block("orb", 693, 725, 510, 510)],
  };

  const boxedCheck = checkShot(film([boxed]), target, 5, 10, "auto");

  expect(boxedCheck.state).toBe("differs");
  expect(boxedCheck.layers[0]?.issues).toContain("replaced");

  const other: Scene = {
    id: "shot-5",
    frames: 30,
    background: "#101943",
    layers: [picture("orb", 693, 725, 510, 510, { src: styleSrc("b") })],
  };

  const otherCheck = checkShot(film([other]), target, 5, 10, "auto");

  expect(otherCheck.state).toBe("differs");
  expect(otherCheck.layers[0]?.issues).toContain("replaced");

  const repinned: Scene = {
    id: "shot-5",
    frames: 30,
    background: "#101943",
    layers: [
      picture("orb", 693, 725, 510, 510, { src: styleSrc("a").replace(/\.png$/u, ".webp") }),
    ],
  };

  const repinnedCheck = checkShot(film([repinned]), target, 5, 10, "auto");

  expect(repinnedCheck.state).toBe("matches");
});

test("every visible instance of an approved layer must match", () => {
  const style = frame([
    image("orb", 693, 725, 510, 510, "a"),
    image("crust", 693, 725, 510, 510, "b"),
  ]);

  const target = shot("shot-5", style);

  const source = film([
    {
      id: "shot-5",
      frames: 30,
      background: "#101943",
      layers: [
        picture("orb", 693, 725, 510, 510),
        picture("orb-copy", 693, 725, 720, 720, { originId: "orb" }),
        picture("crust", 693, 725, 510, 510, { src: styleSrc("b") }),
      ],
    },
  ]);

  const check = checkShot(source, target, 5, 10, "auto");
  const orb = check.layers.find((layer) => layer.layer === "orb");

  expect(check.state).toBe("differs");
  expect(orb?.issues).toContain("resized");
  expect(orb?.issues).toContain("apart");
});

test("renamed pieces with the approved artwork match without an id or originId", () => {
  const style = frame([image("orb", 693, 725, 510, 510, "a")]);
  const target = shot("shot-5", style);

  const hidden: Scene = {
    id: "shot-5",
    frames: 60,
    background: "#101943",
    layers: [
      picture("orb", 693, 725, 510, 510, { from: 54 }),
      picture("orb-0-1", 693, 725, 510, 510, { from: 0, until: 30 }),
      picture("orb-0-2", 693, 725, 510, 510, { from: 30, until: 54 }),
    ],
  };

  const hiddenCheck = checkShot(film([hidden]), target, 5, 20, "auto");

  expect(hiddenCheck.state).toBe("matches");
  expect(hiddenCheck.layers[0]?.issues).toEqual([]);
  expect(hiddenCheck.layers[0]?.actual).toEqual({ x: 693, y: 725, width: 510, height: 510 });

  const renamed: Scene = {
    id: "shot-5",
    frames: 30,
    background: "#101943",
    layers: [picture("orb-0-1", 693, 725, 510, 510)],
  };

  expect(checkShot(film([renamed]), target, 5, 10, "auto").state).toBe("matches");
});

test("bestFrame prefers a visible resized layer over hidden or missing frames", () => {
  const style = frame([image("orb", 10, 10, 10, 10, "a")], 180, 320);

  const hidden: Scene = {
    id: "shot-5",
    frames: 60,
    background: "#101943",
    layers: [picture("orb", 90, 160, 4096, 4096, { from: 1 })],
  };

  expect(Option.getOrThrow(bestFrame(film([hidden], 180, 320), "shot-5", style))).toBe(59);

  const tiny = frame([image("orb", 10, 10, 1, 1, "a")], 180, 320);

  const missing = film(
    [
      {
        id: "shot-5-a",
        frames: 1,
        clip: { id: "shot-5", from: 0, until: 1 },
        background: "#101943",
        layers: [picture("sky", 90, 160, 180, 320, { src: styleSrc("c") })],
      },
      {
        id: "shot-5-b",
        frames: 59,
        clip: { id: "shot-5", from: 1, until: 60 },
        background: "#101943",
        layers: [picture("orb", 90, 160, 4096, 4096)],
      },
    ],
    180,
    320,
  );

  expect(Option.getOrThrow(bestFrame(missing, "shot-5", tiny))).toBe(59);
});
