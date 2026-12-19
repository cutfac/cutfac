import { describe, expect, test } from "bun:test";

import { Effect, Layer, Option, Schema } from "effect";

import { mcpLaunch } from "../src/core/agents.ts";
import { defineVideo } from "../src/core/composition.ts";
import { liveComposition, saveCommand, saveFilm } from "../src/core/compositionStore.ts";
import { requestEdit } from "../src/core/edits.ts";
import { fileKey } from "../src/core/fileName.ts";
import { addFeedback, createItem, getItem, mutateItem } from "../src/core/items.ts";
import type { Feedback } from "../src/core/schema.ts";
import { STYLE_CHECK_FILE, styleCheckFolder } from "../src/core/styleCheckSchema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { STATE_DIR } from "../src/core/workspaceRoot.ts";
import { McpRun, guardWrite } from "../src/mcp/runGuard.ts";
import { testEffect } from "./effect.ts";
import { mcpServer, upToDateAgents } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("run guard"), fakeAgents));

const Doc = Schema.Struct({ composition: Schema.Struct({ revision: Schema.String }) });

const OkResult = Schema.Struct({ ok: Schema.Boolean });

const Choice = Schema.Struct({ variant: Schema.Struct({ id: Schema.String }) });

const Failed = Schema.Struct({ updated: Schema.Unknown });

const film = {
  version: 1,
  output: "[9x16] Guard.mp4",
  width: 144,
  height: 256,
  fps: { num: 30, den: 1 },
  scenes: [{ id: "opening", frames: 30, background: "#221122", layers: [] }],
};

const framedPlan = {
  title: "Guard",
  why: "Opens",
  shots: [
    {
      id: "opening",
      seconds: 1,
      sketch: "",
      visual: "Title",
      line: "",
      purpose: "Open",
      frame: {
        width: 144,
        height: 256,
        background: "#221122",
        layers: [
          {
            kind: "image" as const,
            id: "title",
            x: 72,
            y: 128,
            width: 60,
            height: 60,
            src: `history/compositions/assets/${"a".repeat(64)}.png`,
          },
        ],
      },
    },
  ],
};

const boardRun = (runId: string, status: "running" | "stopped" = "running") => ({
  agent: "claude" as const,
  status,
  startedAt: "2026-12-18T00:00:00.000Z",
  id: runId,
  host: process.pid,
  owned: true,
});

const changeFeedback = (id: string, feedbackId: string, change: (entry: Feedback) => Feedback) =>
  mutateItem(id, (doc) =>
    Effect.succeed({
      ...doc,
      feedback: doc.feedback.map((entry) => (entry.id === feedbackId ? change(entry) : entry)),
    }),
  );

const ENDED = "This run has ended, so Cutfac did not save this change.";

const WAITING =
  "This request is waiting for the board's agent. Leave it, or cancel it on the board first.";

const WORKING = "The board's agent is working on this request. Leave it, or stop that run first.";

const volume = (feedbackId: string) => ({
  kind: "volume" as const,
  range: { from: 0, until: 15 },
  level: 0.5,
  feedbackId,
});

describe("MCP run guard", () => {
  it.live(
    "a board run's token can write while the run is running and is refused once it stopped",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        yield* upToDateAgents;
        const { id, dir } = yield* createItem({ title: "Late edits" });
        const { feedback } = yield* addFeedback(id, { body: "Make the title bigger" });
        yield* changeFeedback(id, feedback.id, (entry) => ({
          ...entry,
          run: boardRun("run-1"),
        }));

        const token = { item: id, request: feedback.id, run: "run-1" };

        const server = yield* mcpServer(ws.root, {
          args: ["--run", JSON.stringify(token)],
        });

        const base = yield* server.call("compose", { id, film }, Doc);
        yield* server.call(
          "save_variant",
          {
            item: id,
            feedbackId: feedback.id,
            label: "bigger",
            revision: base.composition.revision,
          },
          Choice,
        );
        yield* server.call(
          "resolve_feedback",
          { item: id, feedbackId: feedback.id, resolution: "Done" },
          OkResult,
        );

        yield* changeFeedback(id, feedback.id, (entry) =>
          entry.run === undefined
            ? entry
            : { ...entry, run: { ...entry.run, status: "stopped" as const } },
        );
        const before = yield* ws.readText(`${dir}/item.yaml`);

        const resolveError = yield* Effect.flip(
          server.call(
            "resolve_feedback",
            { item: id, feedbackId: feedback.id, resolution: "Late" },
            OkResult,
          ),
        );

        expect(resolveError.message).toContain(ENDED);

        const composeError = yield* Effect.flip(
          server.call(
            "compose",
            { id, revision: base.composition.revision, command: volume(feedback.id) },
            Failed,
          ),
        );

        expect(composeError.message).toContain(ENDED);

        const variantError = yield* Effect.flip(
          server.call(
            "save_variant",
            {
              item: id,
              feedbackId: feedback.id,
              label: "later",
              revision: base.composition.revision,
            },
            Choice,
          ),
        );

        expect(variantError.message).toContain(ENDED);

        const updateError = yield* Effect.flip(
          server.call("update_item", { id, status: "review" }, Schema.Json),
        );

        expect(updateError.message).toContain(ENDED);

        const renderError = yield* Effect.flip(
          server.call(
            "render",
            {
              id,
              command: "echo started > render-started.txt",
              output: "[9x16] never.mp4",
              label: "late",
            },
            Schema.Json,
          ),
        );

        expect(renderError.message).toContain(ENDED);
        expect(yield* ws.exists("render-started.txt")).toBe(false);
        expect(yield* ws.readText(`${dir}/item.yaml`)).toBe(before);
      }),
    30_000,
  );

  it.live(
    "a live run token cannot resolve another waiting request",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        yield* upToDateAgents;
        const { id } = yield* createItem({ title: "Other request" });
        const own = yield* addFeedback(id, { body: "Own run" });
        yield* changeFeedback(id, own.feedback.id, (entry) => ({
          ...entry,
          run: boardRun("run-1"),
        }));
        const other = yield* addFeedback(id, { body: "Waiting" }, { agent: "claude" });
        const token = { item: id, request: own.feedback.id, run: "run-1" };
        const server = yield* mcpServer(ws.root, { args: ["--run", JSON.stringify(token)] });

        const error = yield* Effect.flip(
          server.call(
            "resolve_feedback",
            { item: id, feedbackId: other.feedback.id, resolution: "Mine" },
            OkResult,
          ),
        );

        expect(error.message).toContain(WAITING);
      }),
    30_000,
  );

  it.live(
    "a tokenless MCP server cannot write to a board run or waiting request, but can write a manual one",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        yield* upToDateAgents;
        const { id, dir } = yield* createItem({ title: "Guarded" });
        const owned = yield* addFeedback(id, { body: "Board run" });
        yield* changeFeedback(id, owned.feedback.id, (entry) => ({
          ...entry,
          run: boardRun("run-owned"),
        }));
        const waiting = yield* addFeedback(id, { body: "Waiting" }, { agent: "claude" });
        const manual = yield* addFeedback(id, { body: "Manual" });

        const server = yield* mcpServer(ws.root);
        const base = yield* server.call("compose", { id, film }, Doc);
        const before = yield* ws.readText(`${dir}/item.yaml`);

        const cases = [
          [owned.feedback.id, WORKING],
          [waiting.feedback.id, WAITING],
        ] as const;

        for (const [feedbackId, message] of cases) {
          const resolveError = yield* Effect.flip(
            server.call("resolve_feedback", { item: id, feedbackId, resolution: "Done" }, OkResult),
          );

          expect(resolveError.message).toContain(message);

          const variantError = yield* Effect.flip(
            server.call(
              "save_variant",
              { item: id, feedbackId, label: "one", revision: base.composition.revision },
              Choice,
            ),
          );

          expect(variantError.message).toContain(message);

          const composeError = yield* Effect.flip(
            server.call(
              "compose",
              { id, revision: base.composition.revision, command: volume(feedbackId) },
              Failed,
            ),
          );

          expect(composeError.message).toContain(message);
        }

        expect(yield* ws.readText(`${dir}/item.yaml`)).toBe(before);

        yield* server.call(
          "save_variant",
          {
            item: id,
            feedbackId: manual.feedback.id,
            label: "manual take",
            revision: base.composition.revision,
          },
          Choice,
        );
        yield* server.call(
          "resolve_feedback",
          { item: id, feedbackId: manual.feedback.id, resolution: "Done" },
          OkResult,
        );
      }),
    30_000,
  );

  it.live(
    "a guard that turns false after the lock is taken refuses the compose write under it",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const item = yield* createItem({ title: "Claimed mid-save" });
        const { feedback } = yield* addFeedback(item.id, { body: "Manual edit" });

        yield* saveFilm(item, defineVideo({ ...film, version: 1 }), undefined);

        const before = yield* liveComposition(item);

        if (Option.isNone(before)) throw new Error("The initial film was not saved");

        const lock = `${STATE_DIR}/compositions/${fileKey(item.id)}.lock`;
        const tokenless = McpRun.of({ token: Option.none() });
        let locked = false;

        const guard = Effect.gen(function* () {
          locked = yield* ws.exists(lock);
          yield* changeFeedback(item.id, feedback.id, (entry) => ({
            ...entry,
            run: boardRun("run-claimed"),
          }));
          yield* guardWrite(item.id, feedback.id).pipe(Effect.provideService(McpRun, tokenless));
        });

        const error = yield* Effect.flip(
          saveCommand(
            item.id,
            volume(feedback.id),
            before.value.revision,
            "agent",
            undefined,
            guard,
          ),
        );

        expect(locked).toBe(true);
        expect(error.message).toContain(WORKING);
        expect(Option.getOrThrow(yield* liveComposition(yield* getItem(item.id))).revision).toBe(
          before.value.revision,
        );
      }),
    30_000,
  );

  it.live(
    "check_style_frames refuses a waiting request, another board run's, and an ended run's token",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        yield* upToDateAgents;
        const item = yield* createItem({ title: "Style frames" });

        const { feedback } = yield* requestEdit(item.id, {
          body: "Produce it",
          creative: { kind: "produce", plan: framedPlan },
        });

        yield* saveFilm(item, defineVideo({ ...film, version: 1 }), undefined);

        const check = `${item.dir}/${styleCheckFolder(feedback.id)}/${STYLE_CHECK_FILE}`;
        const args = { id: item.id, feedbackId: feedback.id };
        const token = { item: item.id, request: feedback.id, run: "run-1" };
        const tokenless = yield* mcpServer(ws.root);
        const ended = yield* mcpServer(ws.root, { args: ["--run", JSON.stringify(token)] });

        const cases = [
          [{ waiting: "claude" as const }, tokenless, WAITING],
          [{ run: boardRun("run-owned") }, tokenless, WORKING],
          [{ run: boardRun("run-1", "stopped") }, ended, ENDED],
        ] as const;

        for (const [state, server, message] of cases) {
          yield* changeFeedback(item.id, feedback.id, (entry) => ({
            ...entry,
            waiting: undefined,
            run: undefined,
            ...state,
          }));

          const error = yield* Effect.flip(server.call("check_style_frames", args, Schema.Json));

          expect(error.message).toContain(message);
          expect(yield* ws.exists(check)).toBe(false);
        }
      }),
    30_000,
  );
});

describe("mcpLaunch", () => {
  test("adds --run with the token JSON at the end, and nothing without a token", () => {
    const cli = { command: "bun", args: ["src/cli.ts"] };

    expect(mcpLaunch(cli, "/ws")).toEqual({
      command: "bun",
      args: ["src/cli.ts", "mcp", "--workspace", "/ws"],
    });

    const token = { item: "demo/one", request: "req-1", run: "run-1" };

    expect(mcpLaunch(cli, "/ws", token)).toEqual({
      command: "bun",
      args: ["src/cli.ts", "mcp", "--workspace", "/ws", "--run", JSON.stringify(token)],
    });
  });
});
