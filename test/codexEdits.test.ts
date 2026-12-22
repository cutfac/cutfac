import { expect } from "bun:test";

import { Effect, Layer, Ref, Schema } from "effect";

import type { RunEvent } from "../src/core/agentParse.ts";
import { runEdit } from "../src/core/agentRun.ts";
import { refuse } from "../src/core/approval.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import { addFeedback, createItem, getItem, mutateItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { mcpServer } from "./mcpClient.ts";
import {
  FakeAgentDir,
  codexAppServer,
  codexItem,
  codexParams,
  codexReceived,
  fakeAgents,
  tempWorkspace,
} from "./support.ts";

const it = testEffect(
  EditMaterial.layer.pipe(
    Layer.provideMerge(Layer.merge(tempWorkspace("Codex edits"), fakeAgents)),
  ),
);

for (const planning of [false, true])
  it.live(
    `a ${planning ? "planning " : ""}draft sent through resolve_feedback survives the final one-line reply and reopening`,
    () =>
      Effect.gen(function* () {
        const fakes = yield* FakeAgentDir;
        const server = yield* mcpServer((yield* Workspace).root);
        const reply = "Did anyone pack the passports?";
        const suggestion = "Make the passport line sound more frantic";
        yield* fakes.bin(
          "codex",
          codexAppServer(fakes.calls, codexItem({ type: "agentMessage", text: reply })),
        );
        const { id } = yield* createItem({ title: "Airport" });

        const { feedback } = yield* addFeedback(id, {
          body: "Give me just the opening line",
          ...(planning && { creative: { kind: "ideas" } }),
        });

        const idea = {
          title: "Airport",
          hook: reply,
          premise: "Packing",
          why: "Panic",
          seconds: 15,
        };

        const resolve = server
          .call(
            "resolve_feedback",
            {
              item: id,
              feedbackId: feedback.id,
              resolution: "Wrote a hook",
              suggestion,
              ...(planning && { planning: { ideas: [idea] } }),
            },
            Schema.Json,
          )
          .pipe(Effect.asVoid, Effect.orDie);

        const events = yield* Ref.make<ReadonlyArray<RunEvent>>([]);
        yield* runEdit(undefined)(
          { itemId: id, feedbackId: feedback.id, agent: "codex" },
          (event) =>
            event.type === "text" ? resolve : Ref.update(events, (all) => [...all, event]),
          refuse,
        );

        const [saved] = (yield* getItem(id)).doc.feedback;
        expect(saved?.run).toMatchObject({ reply, suggestion });
        expect((yield* Ref.get(events)).at(-1)).toMatchObject({ type: "done", reply, suggestion });
      }),
    20_000,
  );

it.live("Codex continues an item's edits without reopening its old sidebar thread", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;
    const suggestion = "Fade the chimes out before the voiceover";
    const text = ["Added chimes.", "```suggestion", suggestion, "```"].join("\n");
    yield* fakes.bin(
      "codex",
      codexAppServer(fakes.calls, codexItem({ type: "agentMessage", text })),
    );
    const { id } = yield* createItem({ title: "Intro" });

    const edit = Effect.fnUntraced(function* (body: string) {
      const { feedback } = yield* addFeedback(id, { body });
      const events = yield* Ref.make<ReadonlyArray<RunEvent>>([]);
      yield* runEdit(undefined)(
        { itemId: id, feedbackId: feedback.id, agent: "codex" },
        (event) => Ref.update(events, (all) => [...all, event]),
        refuse,
      );

      return yield* Ref.get(events);
    });

    const events = yield* edit("Add a sound");
    const { doc: first } = yield* getItem(id);
    expect(events.find((event) => event.type === "text")?.text).toBe("Added chimes.");
    expect(first.sessions.codex).toBeUndefined();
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
    expect(input).not.toContain(suggestion);
  }),
);
