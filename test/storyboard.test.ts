import { expect, test } from "bun:test";

import { Option, Effect, Schema } from "effect";
import { createActor, waitFor } from "xstate";

import { buildEditPrompt } from "../src/core/editPrompt.ts";
import { requestEdit } from "../src/core/edits.ts";
import { createItem } from "../src/core/items.ts";
import { composerEn } from "../web/src/i18n/composer-en.tsx";
import { storyMachine, type SubmitStory } from "../web/src/lib/story-machine.ts";
import { productionRequest, storyboard } from "../web/src/lib/storyboard.ts";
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

  expect(Option.isNone(storyboard(reply(-1)))).toBe(true);
  const plan = Option.getOrThrow(storyboard(reply(2)))[1]!;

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
    storyboard(
      JSON.stringify({
        changes: numbers.map((number) => ({ ...opening, number, line: "Take " + number })),
      }),
      edit,
    );

  const next = Option.getOrThrow(reply(3, 1))[0]!;
  expect(next.shots.map((s) => s.line)).toEqual(["Take 1", "Keep this line", "Take 3"]);
  expect(Option.isNone(reply(1))).toBe(true);
  expect(Option.isNone(reply(1, 2, 3))).toBe(true);
  expect(Option.isNone(reply(1, 1))).toBe(true);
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
