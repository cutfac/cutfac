import { expect, test } from "bun:test";

import { Effect, Schema } from "effect";

import { createItem, getItem } from "../src/core/items.ts";
import { planContext } from "../src/core/planning.ts";
import { planComment, replyPlans } from "../src/core/planningResult.ts";
import type { Feedback } from "../src/core/schema.ts";
import { creativeEn } from "../web/src/i18n/creative-en.ts";
import { creativeKo } from "../web/src/i18n/creative-ko.ts";
import {
  actionFor,
  chatAction,
  historyLabel,
  previousWork,
  type CreativeRequest,
} from "../web/src/lib/creative.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const idea = {
  title: "Wind",
  hook: "Loose hat",
  premise: "A race",
  why: "A visible goal",
  seconds: 9,
};

const outline = {
  title: "Wind",
  hook: "A flying hat",
  cast: "A runner",
  story: "It lands",
  look: "Wide",
  script: "Just in time",
};

const plan = {
  title: "Arrival",
  why: "Resolution",
  shots: [{ sketch: "", visual: "Hat lands", line: "Made it", purpose: "Close", seconds: 2 }],
};

test("brainstorming keeps alternate ideas in history and accepts a new stage only on a conversational turn", () => {
  const reply =
    "An introduction\n```creative\n" +
    JSON.stringify({
      ideas: [idea, { ...idea, title: "Sun", approach: "Draw the shadows" }],
      recommendation: { number: 2, reason: "The moving shadow closes the loop." },
    }) +
    "\n```";

  const feedback: Feedback = {
    id: "f1",
    body: "What can we make?",
    at: "1",
    status: "resolved",
    author: "you",
    creative: { kind: "ideas" },
    run: { agent: "codex", startedAt: "1", status: "done", reply },
  };

  expect(previousWork([feedback])[0]?.title).toBe("Wind · Sun");
  const result = replyPlans(feedback, reply)[0];

  if (result?.kind !== "ideas") throw new Error("Expected ideas");
  expect(result.ideas[1]?.approach).toBe("Draw the shadows");
  expect(result.recommendation).toEqual({
    number: 2,
    reason: "The moving shadow closes the loop.",
  });
  expect(planComment(reply)).toBe("An introduction");
  expect(planComment(JSON.stringify({ ideas: [idea] }))).toBe("");
  expect(planComment("Start with the moving shadow.")).toBe("Start with the moving shadow.");
  const answer = JSON.stringify({ outline });
  expect(replyPlans(feedback, answer)).toHaveLength(0);
  const developed = chatAction({ kind: "ideas", options: [idea] }, "Develop the first idea");
  expect(replyPlans({ ...feedback, creative: developed }, answer)[0]).toMatchObject({
    kind: "outline",
    outline: { script: "Just in time" },
  });
});

test("planning history keeps the origin and parent of a version for its label", () => {
  const value = { kind: "board" as const, plan };

  const planning = {
    version: 1 as const,
    created: "1",
    versions: [
      { id: "v1", feedbackId: "f1", index: 0, at: "1", value },
      {
        id: "v2",
        feedbackId: "f2",
        index: 0,
        at: "2",
        parent: "v1",
        manual: true as const,
        origin: "duplicate" as const,
        value,
      },
      {
        id: "v3",
        feedbackId: "f3",
        index: 0,
        at: "3",
        parent: "v2",
        manual: true as const,
        origin: "copy" as const,
        value,
      },
      {
        id: "v4",
        feedbackId: "f4",
        index: 0,
        at: "4",
        parent: "v3",
        manual: true as const,
        origin: "edit" as const,
        value,
      },
      { id: "v5", feedbackId: "f5", index: 0, at: "5", parent: "v4", manual: true as const, value },
      { id: "v6", feedbackId: "f6", index: 0, at: "6", origin: "film" as const, value },
    ],
    drafts: [],
  };

  const records = previousWork([], planning);
  expect(records[1]).toMatchObject({ parent: "v1", origin: "duplicate" });
  expect(records[0]?.parent).toBeUndefined();
  expect(records[0]?.origin).toBeUndefined();

  const numbers = new Map(records.map((record, i) => [record.version, i + 1]));

  const labels = (t: typeof creativeEn) =>
    records.map((record, i) =>
      historyLabel(
        record,
        i + 1,
        record.parent === undefined ? undefined : numbers.get(record.parent),
        t,
      ),
    );

  expect(labels(creativeKo)).toEqual([
    "v1 · 스토리보드",
    "v2 · 줄 복제 (v1에서)",
    "v3 · 내 수정 사본 (v2에서)",
    "v4 · 직접 수정 (v3에서)",
    "v5 · 직접 수정 (v4에서)",
    "v6 · 영상에서 만든 줄",
  ]);
  expect(labels(creativeEn)).toEqual([
    "v1 · Storyboard",
    "v2 · Duplicated row (from v1)",
    "v3 · Copy of my edit (from v2)",
    "v4 · Direct edit (from v3)",
    "v5 · Direct edit (from v4)",
    "v6 · Row from the video",
  ]);
});

test("planning chat cannot promote a question or a request to hold production into a render", () => {
  const context: CreativeRequest = { kind: "board", plan };

  for (const message of [
    "만들어 줘도 될지 검토만 해 줘",
    "Make the video shorter in the script",
    "만들어 줘?",
    "이대로 영상 만들어 주세요. 아직은 연습이야",
    "다른 대본을 만들어 주세요.",
    "Don't render it",
  ])
    expect(chatAction(context, message).kind).toBe("board");

  for (const text of [
    "좋아. 이대로 만들어 줘.",
    "좋아요, 이대로 영상 만들어 주세요.",
    "이대로 제작해줘",
    "Please make this video.",
  ])
    expect(chatAction(context, text).kind).toBe("produce");
  expect(chatAction({ kind: "ideas", options: [idea] }, "Make the video").kind).toBe("ideas");
});

it.live(
  "the production prompt keeps the chosen branch, revised shot and original brief across a storyboard edit",
  () =>
    Effect.gen(function* () {
      const { sendJson, send } = yield* boardServer();
      const item = yield* createItem({ title: "Wind" });

      const post = (creative: CreativeRequest) =>
        sendJson("POST", "/api/item/edit?id=" + item.id, {
          agent: "queue",
          body: "Proceed",
          creative,
        });

      const prepared = yield* decodedOf(
        Schema.Struct({ feedbackId: Schema.String }),
        yield* post({ kind: "board", seed: "Autumn morning", ideas: [idea], outline }),
      );

      const { prompt: preparedPrompt } = yield* decodedOf(
        Schema.Struct({ prompt: Schema.String }),
        yield* send("/api/item/edit/prompt?id=" + item.id + "&feedbackId=" + prepared.feedbackId),
      );

      expect(preparedPrompt).toContain("Just in time");
      expect(preparedPrompt).not.toContain("Render an H.264");

      yield* sendJson("POST", "/api/item/edit?id=" + item.id, {
        body: "Change the final line",
        agent: "queue",
        storyboard: { parent: prepared.feedbackId, selected: [1], plan },
      });
      const { feedback } = (yield* getItem(item.id)).doc;
      const edited = feedback.at(-1)!;

      const production = actionFor(
        { ...planContext(feedback, edited), kind: "board", plan },
        "produce",
      );

      const receipt = yield* decodedOf(
        Schema.Struct({ feedbackId: Schema.String }),
        yield* post(production),
      );

      const { prompt } = yield* decodedOf(
        Schema.Struct({ prompt: Schema.String }),
        yield* send("/api/item/edit/prompt?id=" + item.id + "&feedbackId=" + receipt.feedbackId),
      );

      for (const part of [
        "Autumn morning",
        "Loose hat",
        "Just in time",
        "Made it",
        "Render an H.264",
      ])
        expect(prompt).toContain(part);
    }),
);

test("reopening a work in progress keeps incomplete text and a shot draft separate from other workspaces", async () => {
  let saved = "";

  const sessions = new EditorSessions("studio", null, (value) => {
    saved = value;
  });

  const item = {
    id: "video",
    revisions: { item: "item", planning: "plan", history: "none", kept: "none" },
    dir: "items/video",
    running: false,
    media: [],
    references: [],
    docs: {},
    doc: {
      title: "Test",
      status: "drafting" as const,
      created: "1",
      feedback: [],
      sources: [],
      sessions: {},
    },
    history: { cursor: 0, entries: [], versions: [], heads: {} },
    updatedAt: 0,
  };

  const editor = sessions.open(item.id);
  editor.rememberItem(item);
  editor.set("outlineDrafts", new Map([["script", { ...outline, hook: "" }]]));
  editor.set(
    "storyRequests",
    new Map([["shots", { text: "Tighter", target: { selected: [1], shotIds: ["opening"] } }]]),
  );
  editor.set("storyDrafts", new Map([["shots", plan]]));
  editor.set("storyPick", {
    id: "ideas",
    index: 0,
    selected: [0, 2],
    back: { id: "board", index: 1, version: "v-board" },
  });

  for (let i = 0; i < 48; i++) {
    const id = "other-" + i;
    const other = sessions.open(id);
    sessions.activate(id);
    other.rememberItem({ ...item, id });
    other.set("tab", "details");
  }

  await Promise.resolve();
  const restored = new EditorSessions("studio", saved).open(item.id);
  restored.rememberItem(item);
  expect(restored.get("outlineDrafts").get("script")?.hook).toBe("");
  expect(restored.get("storyRequests").get("shots")?.text).toBe("Tighter");
  expect(restored.get("storyDrafts").get("shots")?.shots[0]?.line).toBe("Made it");
  expect(restored.get("storyPick")?.selected).toEqual([0, 2]);
  expect(restored.get("storyPick")?.back).toEqual({ id: "board", index: 1, version: "v-board" });
  expect(sessions.drafts().has(item.id)).toBe(true);
  const other = new EditorSessions("other", saved).open(item.id);
  other.rememberItem(item);
  expect(other.get("storyDrafts").size).toBe(0);
});

it.live("a placeholder picks up the chosen story title, but a user's own title survives", () =>
  Effect.gen(function* () {
    const { sendJson } = yield* boardServer();
    const item = yield* createItem({ title: "Untitled" });

    const post = (creative: Schema.JsonObject, body: string) =>
      sendJson("POST", "/api/item/edit?id=" + item.id, { agent: "queue", body, creative });

    yield* post({ kind: "ideas", placeholder: "Untitled" }, "Find a subject");
    yield* post({ kind: "outline", options: [idea], conversation: true }, "Develop the first one");
    expect((yield* getItem(item.id)).doc.title).toBe("Untitled");
    yield* post({ kind: "board", outline }, "Create shots");
    expect((yield* getItem(item.id)).doc.title).toBe("Wind");
    yield* sendJson("PATCH", "/api/item?id=" + item.id, { title: "My movie" });
    yield* post({ kind: "produce", plan }, "Make it");
    expect((yield* getItem(item.id)).doc.title).toBe("My movie");
  }),
);
