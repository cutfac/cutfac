import { expect } from "bun:test";

import { Effect, Schema } from "effect";

import { buildEditPrompt } from "../src/core/editPrompt.ts";
import { requestEdit } from "../src/core/edits.ts";
import { createItem } from "../src/core/items.ts";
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
