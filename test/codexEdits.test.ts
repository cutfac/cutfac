import { expect } from "bun:test";

import { Effect, Layer } from "effect";

import { runEdit } from "../src/core/agentRun.ts";
import { refuse } from "../src/core/approval.ts";
import { addFeedback, createItem, getItem, mutateItem } from "../src/core/items.ts";
import { testEffect } from "./effect.ts";
import {
  FakeAgentDir,
  codexAppServer,
  codexItem,
  codexParams,
  codexReceived,
  fakeAgents,
  tempWorkspace,
} from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Codex edits"), fakeAgents));

it.live("Codex continues an item's edits without reopening its old sidebar thread", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;
    yield* fakes.bin(
      "codex",
      codexAppServer(fakes.calls, codexItem({ type: "agentMessage", text: "Added chimes." })),
    );
    const { id } = yield* createItem({ title: "Intro" });

    const edit = Effect.fnUntraced(function* (body: string) {
      const { feedback } = yield* addFeedback(id, { body });
      yield* runEdit(undefined)(
        { itemId: id, feedbackId: feedback.id, agent: "codex" },
        () => Effect.void,
        refuse,
      );
    });

    yield* edit("Add a sound");
    expect((yield* getItem(id)).doc.sessions.codex).toBeUndefined();
    yield* mutateItem(id, (doc) =>
      Effect.succeed({ ...doc, sessions: { codex: "c96d3817-b755-42c1-9a02-f09107dfa915" } }),
    );
    yield* addFeedback(id, { body: "Unsent note" });
    yield* edit("Make it quieter");

    const messages = yield* codexReceived(fakes.calls);
    const starts = messages.filter((m) => m.method?.startsWith("thread/"));
    expect(starts.map((m) => [m.method, m.params?.["ephemeral"]])).toEqual([
      ["thread/start", true],
      ["thread/start", true],
    ]);
    const input = JSON.stringify(codexParams(messages.toReversed(), "turn/start")?.["input"]);
    expect(input).toContain("Add a sound");
    expect(input).toContain("Added chimes.");
    expect(input).toContain("Make it quieter");
    expect(input).not.toContain("Unsent note");
  }),
);
