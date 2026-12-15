import { expect } from "bun:test";
import { join } from "node:path";

import { Deferred, Effect, Fiber, FileSystem, Layer, Schema, Stream } from "effect";

import type { RunEvent } from "../src/core/agentParse.ts";
import { testEffect } from "./effect.ts";
import { type BoardServer, boardServer, jsonOf } from "./routeSupport.ts";
import {
  FAKE_THREAD,
  FakeAgentDir,
  codexAppServer,
  codexParams,
  codexReceived,
  fakeAgents,
  tempWorkspace,
} from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Approvals"), fakeAgents));

/** Claude Code asking to run ffmpeg, offering to allow it from now on. */
const REQUEST = JSON.stringify({
  type: "control_request",
  request_id: "r1",
  request: {
    subtype: "can_use_tool",
    tool_name: "Bash",
    input: { command: "ffmpeg -i clip.mp4 out.mp4" },
    permission_suggestions: [
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "ffmpeg:*" }],
        behavior: "allow",
        destination: "localSettings",
      },
    ],
  },
});

const claudeAsking = Effect.fnUntraced(function* (request: string) {
  const fakes = yield* FakeAgentDir;

  yield* fakes.bin(
    "claude",
    `head -n 1 >/dev/null
echo '{"type":"system","subtype":"init","session_id":"sess-1"}'
echo '${request}'
IFS= read -r answer; printf '%s\\n' "$answer" > "${fakes.calls}/answer"
echo '{"type":"result","subtype":"success","session_id":"sess-1","result":"Done."}'
`,
  );
});

/** The item's run events up to its end, and the first request it puts to the board. */
const watch = Effect.fnUntraced(function* (server: BoardServer, id: string) {
  const asked = yield* Deferred.make<RunEvent>();
  const { events } = yield* server.runs.subscribe(id);

  const collected = yield* events.pipe(
    Stream.tap((event) =>
      event.type === "approval" ? Deferred.succeed(asked, event) : Effect.void,
    ),
    Stream.takeUntil((event) => event.type === "done" || event.type === "error"),
    Stream.runCollect,
    Effect.forkScoped,
  );

  return { asked: Deferred.await(asked), events: Fiber.join(collected) };
});

it.live("a board edit puts Claude's request on the board and takes the answer back to it", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;
    const fs = yield* FileSystem.FileSystem;
    const server = yield* boardServer();
    const { sendJson } = server;

    yield* claudeAsking(REQUEST);
    yield* sendJson("POST", "/api/items", { title: "Clip" });
    const run = yield* watch(server, "clip");

    yield* sendJson("POST", "/api/item/edit?id=clip", { agent: "claude", body: "Cut the clip" });

    expect(yield* run.asked).toEqual({
      type: "approval",
      id: "r1",
      tool: "Bash",
      kind: "command",
      network: false,
      detail: "ffmpeg -i clip.mp4 out.mp4",
      always: true,
      rules: ["Bash(ffmpeg:*)"],
      session: false,
    });

    const answered = yield* sendJson("POST", "/api/item/edit/approval?id=clip", {
      request: "r1",
      answer: "allow",
    });

    expect(answered.status).toBe(200);
    expect(yield* jsonOf(answered)).toEqual({ answered: true });
    expect((yield* run.events).map((event) => event.type)).toEqual([
      "start",
      "approval",
      "approval-settled",
      "done",
    ]);

    const reply = yield* fs
      .readFileString(join(fakes.calls, "answer"))
      .pipe(Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Schema.Json))), Effect.orDie);

    expect(reply).toMatchObject({
      response: {
        request_id: "r1",
        response: { behavior: "allow", updatedInput: { command: "ffmpeg -i clip.mp4 out.mp4" } },
      },
    });

    const late = yield* sendJson("POST", "/api/item/edit/approval?id=clip", {
      request: "r1",
      answer: "deny",
    });

    expect(yield* jsonOf(late)).toEqual({ answered: false });
  }),
);

it.live("takes only the answers the board offers", () =>
  Effect.gen(function* () {
    const { sendJson } = yield* boardServer();

    const unknown = yield* sendJson("POST", "/api/item/edit/approval?id=clip", {
      request: "r1",
      answer: "maybe",
    });

    expect(unknown.status).toBe(400);

    const unnamed = yield* sendJson("POST", "/api/item/edit/approval?id=clip", {
      answer: "allow",
    });

    expect(unnamed.status).toBe(400);
  }),
);

const STYLE_QUESTION = JSON.stringify({
  type: "control_request",
  request_id: "q",
  request: {
    subtype: "can_use_tool",
    tool_name: "AskUserQuestion",
    input: {
      questions: [{ question: "Which style?", options: [{ label: "A" }, { label: "B" }] }],
    },
  },
});

it.live("a custom answer on Claude's question card stays in the chat where it was sent", () =>
  Effect.gen(function* () {
    const server = yield* boardServer();
    const { sendJson } = server;

    yield* claudeAsking(STYLE_QUESTION);
    yield* sendJson("POST", "/api/items", { title: "Clip" });
    const run = yield* watch(server, "clip");

    yield* sendJson("POST", "/api/item/edit?id=clip", { agent: "claude", body: "Pick a style" });
    yield* run.asked;

    const body = "네 가지를 전부 비교해 줘";

    const answer = () =>
      sendJson("POST", "/api/item/edit/approval?id=clip", {
        request: "q",
        answer: { answers: { "Which style?": [body] } },
      });

    expect(yield* jsonOf(yield* answer())).toEqual({ answered: true });
    expect(yield* jsonOf(yield* answer())).toEqual({ answered: false });
    const events = yield* run.events;
    const position = events.find((event) => event.type === "follow-up");

    expect(position).toBeDefined();
    expect(yield* jsonOf(yield* server.send("/api/item?id=clip"))).toMatchObject({
      doc: { feedback: [{ followUps: [{ id: position?.id, question: "Which style?", body }] }] },
    });
  }),
);

it.live("Codex question cards keep public choices and exclude private and unknown answers", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;
    const server = yield* boardServer();

    const question = JSON.stringify({
      method: "item/tool/requestUserInput",
      id: 27,
      params: {
        threadId: FAKE_THREAD,
        turnId: "turn-1",
        questions: [
          { id: "style", question: "Which style?", options: [{ label: "A" }] },
          { id: "private", question: "Private?", isSecret: true },
        ],
      },
    });

    yield* fakes.bin("codex", codexAppServer(fakes.calls, `echo '${question}'\nIFS= read -r line`));
    yield* server.sendJson("POST", "/api/items", { title: "Clip" });
    const run = yield* watch(server, "clip");

    yield* server.sendJson("POST", "/api/item/edit?id=clip", { agent: "codex", body: "Choose" });
    yield* run.asked;
    yield* server.sendJson("POST", "/api/item/edit/approval?id=clip", {
      request: "27",
      answer: { answers: { style: ["A"], private: ["hidden-value"], unknown: ["unknown-value"] } },
    });

    const events = yield* run.events;
    const item = yield* jsonOf(yield* server.send("/api/item?id=clip"));

    expect(JSON.stringify([events, item])).not.toMatch(/hidden-value|unknown-value/);
    expect(item).toMatchObject({ doc: { feedback: [{ followUps: [{ body: "A" }] }] } });
  }),
);

it.live("a typed answer releases Claude's question even with another edit queued", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;
    const fs = yield* FileSystem.FileSystem;
    const server = yield* boardServer();
    const { sendJson } = server;

    yield* fakes.bin(
      "claude",
      `IFS= read -r first
echo '{"type":"system","subtype":"init","session_id":"sess-1"}'
case "$first" in
  *Captions*) ;;
  *) echo '${STYLE_QUESTION}'
     IFS= read -r answer; printf '%s\\n' "$answer" > "${fakes.calls}/answer" ;;
esac
echo '{"type":"result","subtype":"success","result":"Done."}'
`,
    );

    yield* sendJson("POST", "/api/items", { title: "Clip" });
    const run = yield* watch(server, "clip");

    const edit = (body: string, delivery: string) =>
      sendJson("POST", "/api/item/edit?id=clip", { agent: "claude", body, delivery });

    yield* edit("Pick a style", "steer");
    expect(yield* run.asked).toMatchObject({ kind: "question" });

    yield* edit("Captions", "queue");
    expect(yield* server.runs.pending("clip")).toHaveLength(1);
    const response = yield* edit("둘 다 만들어 봐", "steer");

    expect(yield* jsonOf(response)).toMatchObject({
      item: {
        doc: {
          feedback: [
            { body: "Pick a style", followUps: [{ body: "둘 다 만들어 봐" }] },
            { body: "Captions", waiting: "claude" },
          ],
        },
      },
    });
    expect((yield* run.events).map((event) => event.type)).toContain("approval-settled");

    const answer = yield* fs
      .readFileString(join(fakes.calls, "answer"))
      .pipe(Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Schema.Json))));

    expect(answer).toMatchObject({
      response: {
        request_id: "q",
        response: {
          behavior: "allow",
          updatedInput: { answers: { "Which style?": "둘 다 만들어 봐" } },
        },
      },
    });
  }),
);

it.live(
  "a mid-run message reaches Claude and keeps the permission prompt open across results",
  () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const fs = yield* FileSystem.FileSystem;
      const server = yield* boardServer();

      yield* fakes.bin(
        "claude",
        `IFS= read -r first
echo '{"type":"system","subtype":"init","session_id":"sess-1"}'
echo '${REQUEST}'
IFS= read -r note; printf '%s\\n' "$note" > "${fakes.calls}/note"
echo '{"type":"result","subtype":"success","result":"First"}'
printf '%s\\n' "$note" | sed 's/^{/{"isReplay":true,/'
IFS= read -r approval || exit 1
echo '{"type":"result","subtype":"success","result":"Updated"}'
`,
      );
      yield* server.sendJson("POST", "/api/items", { title: "Clip" });
      const run = yield* watch(server, "clip");

      const edit = (body: string) =>
        server.sendJson("POST", "/api/item/edit?id=clip", {
          agent: "claude",
          body,
          delivery: "steer",
        });

      yield* edit("Cut it");
      yield* run.asked;
      expect(yield* jsonOf(yield* edit("Keep the music"))).toMatchObject({ steered: true });
      expect(yield* server.runs.answer("clip", "r1", "deny")).toBe(true);
      expect((yield* run.events).at(-1)).toEqual({ type: "done", reply: "Updated" });

      const note = yield* fs
        .readFileString(join(fakes.calls, "note"))
        .pipe(Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Schema.Json))));

      expect(note).toMatchObject({
        type: "user",
        message: { role: "user", content: "Keep the music" },
      });
    }),
);

it.live(
  "Codex takes a steer on its own turn, answers by question id and can refuse a late steer",
  () =>
    Effect.gen(function* () {
      const fakes = yield* FakeAgentDir;
      const server = yield* boardServer();

      const question = JSON.stringify({
        method: "item/tool/requestUserInput",
        id: 27,
        params: {
          threadId: FAKE_THREAD,
          turnId: "turn-1",
          questions: [{ id: "color", question: "Color?", options: [{ label: "Blue" }] }],
        },
      });

      yield* fakes.bin(
        "codex",
        codexAppServer(
          fakes.calls,
          `
receive() {
  IFS= read -r line || exit 1
  printf '%s\\n' "$line" >> "${fakes.calls}/stdin"
  id=$(printf '%s' "$line" | sed -E 's/.*"id":"([^"]+)".*/\\1/')
}
receive
echo '{"id":"'$id'","result":{"turnId":"turn-1"}}'
echo '${question}'
receive
receive
echo '{"id":"'$id'","error":{"code":-32600,"message":"No active turn"}}'`,
        ),
      );

      yield* server.sendJson("POST", "/api/items", { title: "Clip" });
      const run = yield* watch(server, "clip");

      const edit = (body: string) =>
        server.sendJson("POST", "/api/item/edit?id=clip", {
          agent: "codex",
          body,
          delivery: "steer",
        });

      yield* edit("Cut it");
      expect(yield* jsonOf(yield* edit("Keep the intro"))).toMatchObject({ steered: true });
      yield* run.asked;
      expect((yield* edit("Try purple")).status).toBe(200);
      expect((yield* edit("Too late")).status).toBe(409);
      expect((yield* run.events).at(-1)).toMatchObject({ type: "done" });

      const received = yield* codexReceived(fakes.calls);

      expect(codexParams(received, "turn/steer")).toMatchObject({
        threadId: FAKE_THREAD,
        expectedTurnId: "turn-1",
        input: [{ type: "text", text: "Keep the intro" }],
      });
      expect(received.find((line) => line.id === 27)?.result).toEqual({
        answers: { color: { answers: ["Try purple"] } },
      });
      expect(yield* jsonOf(yield* server.send("/api/item?id=clip"))).toMatchObject({
        doc: { feedback: [{ followUps: [{ body: "Keep the intro" }, { body: "Try purple" }] }] },
      });
    }),
);
