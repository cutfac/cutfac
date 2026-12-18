import { expect, test } from "bun:test";

import { Effect, Option, Schema } from "effect";
import { createActor, SimulatedClock, waitFor } from "xstate";

import type { Composition } from "../src/core/composition.ts";
import { buildEditPrompt } from "../src/core/editPrompt.ts";
import { requestEdit } from "../src/core/edits.ts";
import { createItem } from "../src/core/items.ts";
import { replyPlans } from "../src/core/planningResult.ts";
import { composerEn } from "../web/src/i18n/composer-en.tsx";
import { storyMachine, type SubmitStory } from "../web/src/lib/story-machine.ts";
import {
  compareShots,
  productionRequest,
  followShots,
  sceneTarget,
} from "../web/src/lib/storyboard.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

it.effect("planning keeps the brief without instructing the agent to render a new cut", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Garden", hook: "First bloom" });
    const request = yield* requestEdit(item.id, { body: "/storyboard\nSpring" });
    const prompt = yield* buildEditPrompt(request.item, request.feedback);

    expect(prompt).toContain("First bloom");
    expect(prompt).toContain("```storyboard");
    expect(prompt).not.toContain("Render an H.264");
  }),
);

test("a selected concept carries revised timings and silent shots into production", () => {
  const shot = { seconds: 0.1, visual: "Garden", line: "Morning", purpose: "Open", sketch: "🌿" };

  const concept = {
    title: "Spring",
    why: "A seasonal reveal",
    shots: [shot, { ...shot, seconds: 0.2, line: "" }],
  };

  const reply = (first: number) =>
    "```storyboard\n" +
    JSON.stringify({ concepts: [{ ...concept, shots: [{ ...shot, seconds: first }] }, concept] }) +
    "\n```";

  const request = { body: "/storyboard" };
  expect(replyPlans(request, reply(-1))).toHaveLength(0);
  const value = replyPlans(request, reply(2))[1]!;

  if (value.kind !== "board") throw new Error("Missing concept");
  const plan = value.plan;

  const body = productionRequest(
    { ...plan, shots: [{ ...shot, seconds: 0.7 }, plan.shots[1]!] },
    composerEn.story,
  );

  expect(body).toContain("[0.7–0.9s] Garden\nDialogue or caption · None");
  expect(body).not.toContain("🌿");
});

const opening = {
  seconds: 1,
  visual: "Door",
  line: "Knock",
  sketch: "🚪",
  purpose: "Set the scene",
};

const plan = {
  title: "Visitor",
  why: "A reveal",
  shots: [opening, { ...opening, line: "Keep this line" }, { ...opening, line: "Who is it?" }],
};

it.live(
  "reopening a canvas request gives the agent the saved draft and box, without targeting a video",
  () =>
    Effect.gen(function* () {
      const { send, sendJson } = yield* boardServer();
      const item = yield* createItem({ title: "Visitor" });

      const edit = {
        plan,
        selected: [3],
        region: { x: 0.5, y: 0.2, w: 0.25, h: 0.7 },
        subjects: "🚪",
      };

      const post = (selected: number[]) =>
        sendJson("POST", "/api/item/edit?id=" + item.id, {
          agent: "queue",
          body: "Paint it red",
          storyboard: { ...edit, selected },
        });

      expect((yield* post([1, 2])).status).toBe(400);
      expect((yield* post([4])).status).toBe(400);

      const mixed = yield* sendJson("POST", "/api/item/edit?id=" + item.id, {
        agent: "queue",
        body: "Change this",
        storyboard: edit,
        timecode: 1,
        media: "other.mp4",
      });

      expect(mixed.status).toBe(400);

      const { feedbackId } = yield* decodedOf(
        Schema.Struct({ feedbackId: Schema.String }),
        yield* post([3]),
      );

      const again = yield* send(
        "/api/item/edit/prompt?id=" + item.id + "&feedbackId=" + feedbackId,
      );

      const { prompt } = yield* decodedOf(Schema.Struct({ prompt: Schema.String }), again);

      expect(prompt).toContain("Paint it red");
      expect(prompt).toContain("Keep this line");
      expect(prompt).toContain('"selected":[3]');
      expect(prompt).toContain('"x":0.5');
      expect(prompt).not.toContain("Render an H.264");
    }),
);

test("revisions follow shot numbers and never apply a partial or out-of-scope response", () => {
  const edit = { plan, selected: [1, 3] as const };

  const reply = (...numbers: number[]) =>
    replyPlans(
      { body: "Revise", storyboard: edit },
      JSON.stringify({
        changes: numbers.map((number) => ({ ...opening, number, line: "Take " + number })),
      }),
    );

  const next = reply(3, 1)[0]!;

  if (next.kind !== "board") throw new Error("Missing revision");
  expect(next.plan.shots.map((s) => s.line)).toEqual(["Take 1", "Keep this line", "Take 3"]);
  expect(reply(1)).toHaveLength(0);
  expect(reply(1, 2, 3)).toHaveLength(0);
  expect(reply(1, 1)).toHaveLength(0);
});

test("comparing an inserted shot keeps the other shots lined up with their own timing", () => {
  const a = { ...opening, id: "a" };
  const b = { ...opening, id: "b" };
  const c = { ...opening, id: "c" };

  const comparison = compareShots(
    [a, b, c],
    [a, { ...opening, id: "inserted" }, b, { ...c, line: "Again" }],
  );

  expect(
    comparison.filter((r) => r.changed).map(({ left, right }) => [left?.shot.id, right?.shot.id]),
  ).toEqual([
    [undefined, "inserted"],
    ["c", "c"],
  ]);
  expect(comparison[2]?.left?.start).toBe(1);
  expect(comparison[2]?.right?.start).toBe(2);
  expect(
    compareShots([a, b, c], [a, c])
      .filter((r) => r.changed)
      .map((r) => r.left?.shot.id),
  ).toEqual(["b"]);
});

test("a marked region follows its shot across insertions and cannot silently target its replacement", () => {
  const shot = { ...opening, id: "original" };
  const marker = { selected: [1] as const, region: { x: 0.2, y: 0.3, w: 0.1, h: 0.4 } };
  const picked = Option.getOrThrow(followShots([shot], marker));
  const other = { ...shot, id: "other" };
  const moved = Option.getOrThrow(followShots([other, shot], picked));
  expect(moved.selected).toEqual([2]);
  expect(moved.region).toEqual(marker.region);
  expect(Option.isNone(followShots([other, { ...other, id: "replacement" }], moved))).toBe(true);
});

const scene = (id: string, frames: number, from?: number) => ({
  id,
  frames,
  layers: [],
  background: "#151622",
  ...(from !== undefined && { clip: { id: "turn", from, until: from + frames } }),
});

test("a storyboard jump uses the current video range, without including an unrelated clip between pieces", () => {
  const a = scene("opening", 15);
  const b = scene("split-one", 7, 0);
  const c = scene("split-two", 8, 7);

  const film: Composition = {
    version: 1,
    width: 180,
    height: 320,
    fps: { num: 30, den: 1 },
    scenes: [a, b, c],
    output: "sample.mp4",
  };

  expect(Option.getOrThrow(sceneTarget(film, "turn"))).toEqual({ start: 0.5, end: 1 });
  expect(Option.isNone(sceneTarget({ ...film, scenes: [b, a, c] }, "turn"))).toBe(true);
  expect(Option.isNone(sceneTarget(film, "missing"))).toBe(true);
});

const filmOf = (...scenes: Composition["scenes"]): Composition => ({
  version: 1,
  width: 180,
  height: 320,
  fps: { num: 30, den: 1 },
  scenes: [...scenes],
  output: "sample.mp4",
});

const continuous = (...scenes: Composition["scenes"]) =>
  Option.isSome(sceneTarget(filmOf(...scenes), "turn"));

test("a storyboard jump rejects pieces that do not continue in the source", () => {
  expect({
    swapped: continuous(scene("late", 30, 30), scene("early", 30, 0)),
    duplicated: continuous(scene("one", 30, 0), scene("two", 30, 0)),
    deleted: continuous(scene("first", 30, 0), scene("second", 30, 45)),
  }).toEqual({ swapped: false, duplicated: false, deleted: false });
});

test("pausing a preview holds the cut and seeking restarts its own duration", () => {
  const clock = new SimulatedClock();
  const actor = createActor(storyMachine, { clock }).start();

  try {
    actor.send({
      type: "select",
      target: { selected: [3], region: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } },
    });
    actor.send({ type: "play", ends: [1, 6, 9] });
    expect(actor.getSnapshot().context.selection).toBeUndefined();
    actor.send({ type: "pause" });
    clock.increment(1900);
    expect(actor.getSnapshot().context.index).toBe(0);
    actor.send({ type: "seek", index: 1 });
    expect(actor.getSnapshot().context.index).toBe(1);
    actor.send({ type: "resume" });
    clock.increment(4500);
    expect(actor.getSnapshot().context.index).toBe(1);
    clock.increment(600);
    expect(actor.getSnapshot().context.index).toBe(2);
    actor.send({ type: "seek", index: 0 });
    clock.increment(1200);
    expect(actor.getSnapshot().context.index).toBe(1);
    actor.send({ type: "select", target: { selected: [2] } });
    clock.increment(12000);
    expect(actor.getSnapshot().context.selection?.selected).toEqual([2]);
    actor.send({ type: "cancel" });
    actor.send({ type: "resume" });
    clock.increment(5500);
    expect(actor.getSnapshot().context.index).toBe(2);
  } finally {
    actor.stop();
  }
});

test("a request stays with its shot and marked area when the user looks at another cut", () => {
  const actor = createActor(storyMachine).start();

  try {
    const target = {
      selected: [2] as const,
      shotIds: ["door"],
      region: { x: 0.1, y: 0.2, w: 0.4, h: 0.5 },
    };

    actor.send({ type: "select", target });
    actor.send({ type: "write", text: "Move the handle" });
    actor.send({ type: "cancel" });
    actor.send({ type: "select", target: { selected: [2], shotIds: ["window"] } });
    expect(actor.getSnapshot().context.text).toBe("");
    actor.send({ type: "select", target: { selected: [3], shotIds: ["door"] } });
    expect(actor.getSnapshot().context.text).toBe("");
    actor.send({ type: "select", target: { ...target, selected: [3] } });
    expect(actor.getSnapshot().context.text).toBe("Move the handle");
  } finally {
    actor.stop();
  }
});

test("double submit sends once and a failed request can retry with the same selection and text", async () => {
  const actor = createActor(storyMachine).start();
  const target = { selected: [2] as const, region: { x: 0.1, y: 0, w: 0.5, h: 0.6 } };
  const sent: unknown[] = [];

  const submit: SubmitStory = async (body, selection) => {
    sent.push({ body, selection });

    if (sent.length === 1) throw new Error("Offline");

    return true;
  };

  try {
    actor.send({ type: "select", target });
    actor.send({ type: "write", text: "Move left" });
    actor.send({ type: "submit", send: submit });
    actor.send({ type: "submit", send: submit });
    actor.send({ type: "select", target: { selected: [1] } });
    await waitFor(actor, (s) => s.matches({ ready: "asking" }) && !!s.context.error, {
      timeout: 1000,
    });
    expect(sent).toHaveLength(1);
    actor.send({ type: "submit", send: submit });
    await waitFor(actor, (s) => s.matches({ ready: "idle" }), { timeout: 1000 });
    expect(sent[1]).toEqual({ body: "Move left", selection: target });
    expect(actor.getSnapshot().context.text).toBe("");
  } finally {
    actor.stop();
  }
});
