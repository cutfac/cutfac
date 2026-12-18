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

test("intended growth, co-moving partners, one moving partner, and an absent partner do not flag apart", () => {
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

  const openingStyle = frame([
    image("box", 540, 960, 400, 300, "a"),
    image("lid", 540, 960, 400, 300, "b"),
  ]);

  const opening: Scene = {
    id: "shot-5",
    frames: 90,
    background: "#101943",
    layers: [
      picture("box", 540, 960, 400, 300),
      picture("lid", 540, 960, 400, 300, { src: styleSrc("b"), toX: 900, toY: 300 }),
    ],
  };

  const openingSource = film([opening]);
  const openingPicked = Option.getOrThrow(bestFrame(openingSource, "shot-5", openingStyle));

  const openingCheck = checkShot(
    openingSource,
    shot("shot-5", openingStyle),
    5,
    openingPicked,
    "auto",
  );

  expect(openingPicked).toBe(0);
  expect(openingCheck.state).toBe("matches");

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

test("full-canvas style layers are never paired for apart checks", () => {
  const style = frame([
    image("sky", 540, 960, 1080, 1920, "a"),
    image("shop", 540, 960, 1080, 1920, "b"),
  ]);

  const target = shot("shot-5", style);

  const source = film([
    {
      id: "shot-5",
      frames: 90,
      background: "#101943",
      layers: [
        picture("sky", 540, 960, 1080, 1920, { toX: 400 }),
        picture("shop", 540, 960, 1080, 1920, { src: styleSrc("b"), toX: 300 }),
      ],
    },
  ]);

  const picked = Option.getOrThrow(bestFrame(source, "shot-5", style));
  const check = checkShot(source, target, 5, picked, "auto");

  expect(picked).toBe(0);
  expect(check.state).toBe("matches");
  expect(check.layers.every((layer) => layer.issues.length === 0)).toBe(true);
});

test("paired layers match by instance instead of cross product, while different growth stays apart", () => {
  const style = frame([
    image("orb", 693, 725, 510, 510, "a"),
    image("crust", 693, 725, 510, 510, "b"),
  ]);

  const target = shot("shot-5", style);

  const overlap = film([
    {
      id: "shot-5",
      frames: 60,
      background: "#101943",
      layers: [
        picture("orb", 693, 725, 510, 510, { until: 34 }),
        picture("orb-big", 693, 725, 720, 720, { originId: "orb", from: 30 }),
        picture("crust", 693, 725, 510, 510, { src: styleSrc("b"), until: 34 }),
        picture("crust-big", 693, 725, 720, 720, {
          src: styleSrc("b"),
          originId: "crust",
          from: 30,
        }),
      ],
    },
  ]);

  const picked = Option.getOrThrow(bestFrame(overlap, "shot-5", style));
  const check = checkShot(overlap, target, 5, picked, "auto");

  expect(picked).toBe(29);
  expect(check.state).toBe("matches");

  const growth = film([
    {
      id: "shot-5",
      frames: 60,
      background: "#101943",
      layers: [
        picture("orb", 693, 725, 510, 510, { until: 20 }),
        picture("orb-2", 693, 725, 580, 580, { originId: "orb", from: 20, until: 40 }),
        picture("orb-3", 693, 725, 720, 720, { originId: "orb", from: 40 }),
        picture("crust", 693, 725, 510, 510, { src: styleSrc("b"), until: 30 }),
        picture("crust-2", 693, 725, 720, 720, {
          src: styleSrc("b"),
          originId: "crust",
          from: 30,
        }),
      ],
    },
  ]);

  const growthCheck = checkShot(
    growth,
    target,
    5,
    Option.getOrThrow(bestFrame(growth, "shot-5", style)),
    "auto",
  );

  const orb = growthCheck.layers.find((layer) => layer.layer === "orb");

  expect(growthCheck.frame).toBe(20);
  expect(growthCheck.state).toBe("differs");
  expect(orb?.issues).toContain("resized");
  expect(orb?.issues).toContain("apart");
});

test("a one-frame timing offset between partners is not apart", () => {
  const style = frame([
    image("orb", 693, 725, 510, 510, "a"),
    image("crust", 693, 725, 510, 510, "b"),
  ]);

  const target = shot("shot-5", style);

  const source = film([
    {
      id: "shot-5",
      frames: 60,
      background: "#101943",
      layers: [
        picture("orb", 693, 725, 510, 510, { until: 30 }),
        picture("orb-big", 693, 725, 720, 720, { originId: "orb", from: 30 }),
        picture("crust", 693, 725, 510, 510, { src: styleSrc("b"), until: 29 }),
        picture("crust-big", 693, 725, 720, 720, {
          src: styleSrc("b"),
          originId: "crust",
          from: 29,
        }),
      ],
    },
  ]);

  const picked = Option.getOrThrow(bestFrame(source, "shot-5", style));
  const check = checkShot(source, target, 5, picked, "auto");

  expect(picked).toBe(28);
  expect(check.state).toBe("matches");
  expect(check.layers.every((layer) => layer.issues.length === 0)).toBe(true);
});

test("the scan falls back to unambiguous artwork when a late piece has no originId", () => {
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
        picture("orb-late", 693, 725, 720, 720, { from: 60 }),
        picture("crust", 693, 725, 510, 510, { src: styleSrc("b"), from: 45 }),
      ],
    },
  ]);

  const picked = Option.getOrThrow(bestFrame(source, "shot-5", style));
  const check = checkShot(source, target, 5, picked, "auto");
  const orb = check.layers.find((layer) => layer.layer === "orb");

  expect(picked).toBe(59);
  expect(check.frame).toBe(60);
  expect(check.state).toBe("differs");
  expect(orb?.issues).toContain("resized");
  expect(orb?.issues).toContain("apart");
});

test("artwork fallback is skipped when two style layers share the artwork", () => {
  const style = frame([
    image("star1", 200, 200, 100, 100, "a"),
    image("star2", 200, 800, 100, 100, "a"),
  ]);

  const target = shot("shot-5", style);

  const source = film([
    {
      id: "shot-5",
      frames: 30,
      background: "#101943",
      layers: [picture("s-one", 200, 200, 100, 100), picture("s-two", 200, 800, 100, 100)],
    },
  ]);

  const picked = Option.getOrThrow(bestFrame(source, "shot-5", style));
  const check = checkShot(source, target, 5, picked, "auto");

  expect(check.state).toBe("differs");
  expect(check.layers.map((layer) => layer.issues)).toEqual([["missing"], ["missing"]]);
});
