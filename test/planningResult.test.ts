import { expect, test } from "bun:test";

import { Option, Schema } from "effect";

import { PlanningResult, planningResult, plansFrom } from "../src/core/planningResult.ts";
import type { Concept, FilmStill, StoryboardEdit } from "../src/core/storyboard.ts";
import type { StyleFrame } from "../src/core/styleFrame.ts";

const digest = "a".repeat(64);

const still: FilmStill = {
  src: `history/compositions/assets/${digest}.jpg`,
  width: 540,
  height: 960,
  scene: "s1",
  revision: "rev-1",
  digest,
  time: 0.5,
};

const frame: StyleFrame = {
  width: 180,
  height: 320,
  background: "#162031",
  layers: [
    {
      kind: "image",
      id: "sky",
      src: still.src,
      x: 90,
      y: 80,
      width: 180,
      height: 160,
    },
  ],
};

const baseShot = {
  sketch: "🌱",
  visual: "Platform",
  line: "Go",
  purpose: "Opening",
  seconds: 2,
};

const subject = { id: "plant", kind: "rect", x: 0.2, y: 0.1, w: 0.3, h: 0.6 } as const;

const plan: Concept = {
  title: "Return",
  why: "Waiting",
  shots: [
    { ...baseShot, id: "s1", frame, still, figures: [subject] },
    { ...baseShot, id: "s2", line: "Stay", still: { ...still, scene: "s2" } },
    { ...baseShot, id: "s3", line: "Bye" },
  ],
};

const edit: StoryboardEdit = { plan, selected: [1] };

type ChangeShot = { visual?: string; sketch?: string; drawing?: string; purpose?: string };

const change = (number: number, line: string, id?: string, shot: ChangeShot = {}) => ({
  ...baseShot,
  ...shot,
  number,
  line,
  ...(id !== undefined && { id }),
});

const alternatives = (...lines: string[]) => ({
  alternatives: lines.map((line) => ({ changes: [change(1, line, "s1")] })),
});

const plans = (text: string) =>
  plansFrom({ body: "Two options", storyboard: edit }, Option.getOrThrow(planningResult(text)));

const titles = (text: string) =>
  plans(text).map((value) => (value.kind === "board" ? value.plan.title : undefined));

test("the MCP planning schema describes each nonempty storyboard list without repeating its first item", () => {
  const { schema } = Schema.toJsonSchemaDocument(PlanningResult);
  const branch = Schema.Struct({ properties: Schema.JsonObject });
  const options = Schema.decodeUnknownSync(Schema.Array(branch))(schema.anyOf);

  for (const key of ["concepts", "changes"]) {
    const list = options.find(({ properties }) => key in properties)?.properties[key];

    expect(list).toHaveProperty("minItems", 1);
    expect(list).toHaveProperty("items");
    expect(list).not.toHaveProperty("prefixItems");
  }
});

test("a text revision keeps the user's figures, but a replacement concept starts fresh", () => {
  const [revised] = plans(JSON.stringify({ changes: [change(1, "Wait")] }));

  if (revised?.kind !== "board") throw new Error("Missing revision");
  expect(revised.plan.shots[0]).toMatchObject({ line: "Wait", figures: [subject] });

  const [replacement] = plansFrom(
    { body: "Start again", creative: { kind: "board", plan } },
    { concepts: [{ ...plan, shots: [{ ...baseShot, id: "s1" }] }] },
  );

  if (replacement?.kind !== "board") throw new Error("Missing replacement");
  expect(replacement.plan.shots[0]?.figures).toBeUndefined();
});

test("each alternative inherits the submitted figures independently, and replacing or clearing them keeps the frame", () => {
  const moved = { ...subject, x: 0.6 };
  const cut = change(1, baseShot.line);

  const boards = plans(
    JSON.stringify({
      alternatives: [
        { changes: [{ ...cut, figures: [moved] }] },
        { changes: [change(1, "Wait")] },
        { changes: [{ ...cut, figures: [] }] },
        { changes: [change(1, "Stay")] },
      ],
    }),
  );

  const shots = boards.map((value) => {
    if (value.kind !== "board") throw new Error("Missing board");

    return value.plan.shots[0]!;
  });

  expect(shots.map((shot) => shot.figures)).toEqual([[moved], [subject], [], [subject]]);

  for (const shot of shots) expect(shot.frame).toEqual(frame);
});

test("storyboard alternatives return one board per option when every option is a complete revision", () => {
  expect(Option.isNone(planningResult(JSON.stringify(alternatives("Option A"))))).toBe(true);
  expect(Option.isNone(planningResult(JSON.stringify(alternatives("A", "B", "C", "D", "E"))))).toBe(
    true,
  );

  const boards = plans(JSON.stringify(alternatives("Option A", "Option B", "Option C")));

  expect(
    boards.map((value) =>
      value.kind === "board" ? value.plan.shots.map((shot) => [shot.id, shot.line]) : undefined,
    ),
  ).toEqual([
    [
      ["s1", "Option A"],
      ["s2", "Stay"],
      ["s3", "Bye"],
    ],
    [
      ["s1", "Option B"],
      ["s2", "Stay"],
      ["s3", "Bye"],
    ],
    [
      ["s1", "Option C"],
      ["s2", "Stay"],
      ["s3", "Bye"],
    ],
  ]);

  const single = Option.getOrThrow(
    planningResult(JSON.stringify({ changes: [change(1, "Single", "s1")] })),
  );

  expect(plansFrom({ body: "Revise", storyboard: edit }, single)).toMatchObject([
    { kind: "board", plan: { title: "Return" } },
  ]);
});

test("a storyboard alternative that changes anything but the selected shots rejects every option", () => {
  const wrongShot = {
    alternatives: [
      { changes: [change(1, "Option A", "s1")] },
      { changes: [change(2, "Option B", "s2")] },
    ],
  };

  expect(plans(JSON.stringify(wrongShot))).toEqual([]);

  const extraShot = {
    alternatives: [
      { changes: [change(1, "Option A", "s1")] },
      { changes: [change(1, "Option B", "s1"), change(3, "Option B", "s3")] },
    ],
  };

  expect(plans(JSON.stringify(extraShot))).toEqual([]);

  const wrongId = {
    alternatives: [
      { changes: [change(1, "Option A", "s1")] },
      { changes: [change(1, "Option B", "s2")] },
    ],
  };

  expect(plans(JSON.stringify(wrongId))).toEqual([]);
});

test("a storyboard alternative that redraws a cut keeps its id and drops its frame and still", () => {
  const options = [
    { title: "Close", line: "Option A", shot: { visual: "Face" } },
    { title: "Wide", line: "Option B", shot: { drawing: "M0 0 L10 10" } },
    { title: "Leaf", line: "Option C", shot: { sketch: "🌿" } },
  ];

  const boards = plans(
    JSON.stringify({
      alternatives: options.map(({ title, line, shot }) => ({
        title,
        changes: [change(1, line, "s1", shot)],
      })),
    }),
  );

  for (const [index, value] of boards.entries()) {
    if (value.kind !== "board") throw new Error("Missing board");
    const [first, second, third] = value.plan.shots;

    expect(first).toMatchObject({ id: "s1", line: options[index]!.line, figures: [subject] });
    expect(first?.frame).toBeUndefined();
    expect(first?.still).toBeUndefined();
    expect(second).toEqual(plan.shots[1]!);
    expect(second?.still?.digest).toBe(digest);
    expect(third).toEqual(plan.shots[2]!);
  }
});

test("a storyboard alternative that changes only text keeps the cut's frame", () => {
  const boards = plans(
    JSON.stringify({
      alternatives: [
        { changes: [change(1, "Option A", "s1", { purpose: "New beat" })] },
        { changes: [change(1, "Option B", "s1", { purpose: "Other beat" })] },
      ],
    }),
  );

  for (const [index, value] of boards.entries()) {
    if (value.kind !== "board") throw new Error("Missing board");
    const [first] = value.plan.shots;

    expect(first).toMatchObject({
      id: "s1",
      line: index === 0 ? "Option A" : "Option B",
      purpose: index === 0 ? "New beat" : "Other beat",
      frame,
    });
    expect(first?.still).toBeUndefined();
  }
});

test("storyboard alternatives keep their own titles or number untitled ones", () => {
  expect(
    titles(
      JSON.stringify({
        alternatives: [
          { title: "Quiet start", changes: [change(1, "Option A", "s1")] },
          { title: "Loud start", changes: [change(1, "Option B", "s1")] },
        ],
      }),
    ),
  ).toEqual(["Quiet start", "Loud start"]);

  expect(titles(JSON.stringify(alternatives("Option A", "Option B")))).toEqual([
    "Return · 1",
    "Return · 2",
  ]);
});

test("a single storyboard revision keeps the frame when it redraws a cut", () => {
  const single = Option.getOrThrow(
    planningResult(JSON.stringify({ changes: [change(1, "Single", "s1", { visual: "Face" })] })),
  );

  const [value] = plansFrom({ body: "Revise", storyboard: edit }, single);

  if (value?.kind !== "board") throw new Error("Missing board");
  expect(value.plan.shots[0]).toMatchObject({ visual: "Face", frame });
});
