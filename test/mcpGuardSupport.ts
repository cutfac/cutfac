import { Effect, Option } from "effect";

import { defineScene, defineVideo } from "../src/core/composition.ts";
import { fileKey } from "../src/core/fileName.ts";
import { mutateItem } from "../src/core/items.ts";
import type { Feedback } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { STATE_DIR } from "../src/core/workspaceRoot.ts";
import { McpRun, guardWrite } from "../src/mcp/runGuard.ts";

export const film = {
  version: 1,
  output: "[9x16] Guard.mp4",
  width: 144,
  height: 256,
  fps: { num: 30, den: 1 },
  scenes: [{ id: "opening", frames: 30, background: "#221122", layers: [] }],
};

export const framedPlan = {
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

export const boardRun = (runId: string, status: "running" | "stopped" = "running") => ({
  agent: "claude" as const,
  status,
  startedAt: "2026-12-18T00:00:00.000Z",
  id: runId,
  host: process.pid,
  owned: true,
});

export const changeFeedback = (
  id: string,
  feedbackId: string,
  change: (entry: Feedback) => Feedback,
) =>
  mutateItem(id, (doc) =>
    Effect.succeed({
      ...doc,
      feedback: doc.feedback.map((entry) => (entry.id === feedbackId ? change(entry) : entry)),
    }),
  );

export const ENDED =
  "This run has ended (the user stopped or restarted it on the board), so Cutfac did not save this change. Stop working on this request and end your reply; don't retry.";

export const WAITING =
  "This request is waiting for the board's agent. Leave it, or cancel it on the board first.";

export const WORKING =
  "The board's agent is working on this request. Leave it, or stop that run first.";

export const volume = (feedbackId: string) => ({
  kind: "volume" as const,
  range: { from: 0, until: 15 },
  level: 0.5,
  feedbackId,
});

export const lockOf = (id: string) => `${STATE_DIR}/compositions/${fileKey(id)}.lock`;

export const claimingGuard = (id: string, feedbackId: string, seen: { locked: boolean }) =>
  Effect.gen(function* () {
    const ws = yield* Workspace;

    seen.locked = yield* ws.exists(lockOf(id));
    yield* changeFeedback(id, feedbackId, (entry) => ({
      ...entry,
      run: boardRun("run-claimed"),
    }));
    yield* guardWrite(id, feedbackId).pipe(
      Effect.provideService(McpRun, McpRun.of({ token: Option.none() })),
    );
  });

export const smallFilm = (second: string, first = "first") =>
  defineVideo({
    version: 1,
    width: 160,
    height: 90,
    fps: { num: 30, den: 1 },
    output: "Master.mp4",
    scenes: [
      defineScene({
        id: "scene-01",
        frames: 30,
        background: "#111111",
        layers: [
          { id: "title", kind: "text", text: first, color: "#ffffff", x: 80, y: 45, size: 16 },
        ],
      }),
      defineScene({
        id: "scene-02",
        frames: 30,
        background: "#222222",
        layers: [
          { id: "title", kind: "text", text: second, color: "#ffffff", x: 80, y: 45, size: 16 },
        ],
      }),
    ],
  });
