import { expect, test } from "bun:test";

import { Effect, Layer, Schema } from "effect";

import { LiveComposition, type Composition } from "../src/core/composition.ts";
import { loadFilm, saveFilm } from "../src/core/compositionStore.ts";
import { buildEditPrompt } from "../src/core/editPrompt.ts";
import { requestEdit, pickVariant } from "../src/core/edits.ts";
import { undo } from "../src/core/history.ts";
import { readHistory } from "../src/core/historyStore.ts";
import { addFeedback, createItem, getItem, mutateItem } from "../src/core/items.ts";
import { nowIso } from "../src/core/time.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { mcpServer, upToDateAgents } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("compose"), fakeAgents));

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const Doc = Schema.Struct({ composition: LiveComposition });

const Result = Schema.Struct({
  status: Schema.String,
  reuse: Schema.optional(Schema.Struct({ encoded: Schema.Int, reused: Schema.Int })),
});

const Choice = Schema.Struct({ variant: Schema.Struct({ id: Schema.String }) });

function title(size: number) {
  return {
    version: 1,
    output: "[9x16] Test.mp4",
    width: 144,
    height: 256,
    fps: { num: 30, den: 1 },
    scenes: [
      { id: "opening", frames: 360, background: "#221122", layers: [] },
      {
        id: "middle",
        frames: 90,
        background: "#101010",
        layers: [
          { id: "title", kind: "text", text: "컷팩", color: "#ffffff", size, x: 72, y: 140 - size },
        ],
      },
      { id: "close", frames: 450, background: "#221122", layers: [] },
    ],
  } satisfies Composition;
}

live(
  "a request on an unpublished 12–15s selection can compare three takes and keep matching code",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Choices" });
      const { id } = item;
      yield* upToDateAgents;
      const server = yield* mcpServer(ws.root);
      const base = yield* server.call("compose", { id, film: title(18) }, Doc);
      expect((yield* getItem(id)).media).toHaveLength(0);

      const requested = yield* requestEdit(id, {
        body: "여기 자막 크기를 키우고 조금 위로 올려줘",
        timecode: 12,
        end: 15,
        variants: 3,
      });

      const prompt = yield* buildEditPrompt(requested.item, requested.feedback);
      expect(prompt).toContain("compose");
      expect(prompt).toContain("0:12");
      const target = { item: id, feedbackId: requested.feedback.id };

      const { selections } = yield* server.call(
        "compose",
        { id },
        Schema.Struct({
          selections: Schema.Array(
            Schema.Struct({
              feedbackId: Schema.String,
              range: Schema.Struct({ from: Schema.Int, until: Schema.Int }),
              scenes: Schema.Array(Schema.String),
            }),
          ),
        }),
      );

      expect(selections).toEqual([
        { feedbackId: target.feedbackId, range: { from: 360, until: 450 }, scenes: ["middle"] },
      ]);

      const clip = yield* server.call(
        "render",
        { id, composition: base.composition.revision, range: { from: 360, until: 361 } },
        Schema.Struct({ status: Schema.String, output: Schema.String }),
      );

      expect(clip.status).toBe("done");

      const review = yield* server.call(
        "review_media",
        { id, file: clip.output, times: [0], transitions: [] },
        Schema.Struct({ frames: Schema.Array(Schema.Struct({ t: Schema.Finite })) }),
      );

      expect(review.frames).toEqual([{ t: 0 }]);
      expect((yield* getItem(id)).media).toHaveLength(0);
      let revision = base.composition.revision;
      const options: string[] = [];

      for (const size of [22, 27, 32]) {
        const next = yield* server.call("compose", { id, film: title(size), revision }, Doc);

        if (size === 22) expect(next.composition.changes).toEqual([{ from: 360, until: 450 }]);
        revision = next.composition.revision;
        const label = String(size);

        const rendered = yield* server.call(
          "render",
          { id, composition: revision, focus: 360, label },
          Result,
        );

        expect(rendered.status).toBe("done");

        if (size !== 22) expect(rendered.reuse).toEqual({ encoded: 90, reused: 810 });
        const saved = yield* server.call("save_variant", { ...target, label, revision }, Choice);
        options.push(saved.variant.id);
      }

      yield* server.call(
        "resolve_feedback",
        { ...target, resolution: "Choose a title." },
        Schema.Unknown,
      );
      expect((yield* getItem(id)).media).toHaveLength(0);
      expect(yield* loadFilm(item)).toEqual(title(18));
      const selected = yield* pickVariant(id, target.feedbackId, options[1] ?? "");
      expect(selected.media.map((m) => m.name)).toEqual([title(27).output]);
      const restored = yield* server.call("compose", { id }, Doc);
      expect(restored.composition.film).toEqual(title(27));
      expect(restored.composition.published).toBe(true);
    }),
  30000,
);

it.live(
  "an agent can replace a selected interval in place but cannot extend it or clobber a later edit",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Spot" });
      const { id } = item;
      yield* upToDateAgents;
      const server = yield* mcpServer(ws.root);
      const original = title(18);
      const base = yield* server.call("compose", { id, film: original }, Doc);
      const range = { from: 330, until: 390 };

      const panel = {
        kind: "box" as const,
        id: "art",
        x: 72,
        y: 128,
        width: 144,
        height: 256,
        color: "#108090",
      };

      const opening = { ...original.scenes[0]!, layers: [{ ...panel, from: 330 }] };

      const middle = {
        ...original.scenes[1]!,
        layers: [...original.scenes[1]!.layers, { ...panel, until: 30 }],
      };

      const { feedback } = yield* addFeedback(id, { body: "Cover the cut", timecode: 11, end: 13 });
      yield* addFeedback(id, { body: "Another change", timecode: 20, end: 21 });
      const patch = { feedbackId: feedback.id, range, scenes: [middle, opening] };
      const request = { id, revision: base.composition.revision, patch };

      const result = yield* server.call(
        "compose",
        request,
        Schema.Struct({
          updated: Schema.Struct({ revision: Schema.String, changes: Schema.Array(Schema.Json) }),
        }),
      );

      const revision = result.updated.revision;
      expect((yield* readHistory(item)).versions.at(-1)?.feedbackId).toBe(feedback.id);
      expect(result.updated.changes).toEqual([
        { from: 330, until: 360 },
        { from: 360, until: 390 },
      ]);

      const rejected = (value: Schema.JsonObject) =>
        Effect.flip(server.call("compose", value, Schema.Struct({ updated: Schema.Unknown })));

      expect((yield* rejected(request)).message).toContain("changed");
      expect(
        (yield* rejected({ id, revision, patch: { ...patch, range: { from: 329, until: 390 } } }))
          .message,
      ).toContain("selection");
      expect(
        (yield* rejected({
          id,
          revision,
          patch: { range, scenes: [{ ...middle, background: "#000000" }] },
        })).message,
      ).toContain("outside");
      expect(
        (yield* rejected({ id, revision, patch: { range, scenes: [{ ...middle, id: "typo" }] } }))
          .message,
      ).toContain("typo");
      expect((yield* loadFilm(item)).scenes).toEqual([
        opening,
        middle,
        ...original.scenes.slice(2),
      ]);
    }),
  15000,
);

live(
  "a queued request follows its shot and box through an insertion and cannot edit a substitute",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Anchor" });
      const { id } = item;
      yield* upToDateAgents;
      const initial = title(18);
      yield* saveFilm(item, initial, undefined);
      const region = { at: 12.1, x: 0.25, y: 0.25, w: 0.5, h: 0.5 };

      const { feedback } = yield* requestEdit(
        id,
        { body: "Replace the highlighted shot", timecode: 12, end: 13, region },
        { agent: "codex" },
      );

      const startedAt = yield* nowIso;
      yield* mutateItem(id, (doc) =>
        Effect.succeed({
          ...doc,
          feedback: doc.feedback.map((entry) =>
            entry.id === feedback.id
              ? {
                  ...entry,
                  waiting: undefined,
                  run: {
                    agent: "codex" as const,
                    status: "running" as const,
                    startedAt,
                    id: "run-1",
                    host: process.pid,
                    owned: true,
                  },
                }
              : entry,
          ),
        }),
      );

      const token = { item: id, request: feedback.id, run: "run-1" };
      const server = yield* mcpServer(ws.root, { args: ["--run", JSON.stringify(token)] });
      const first = yield* server.call("compose", { id }, Doc);

      const intro = { id: "intro", frames: 90, background: "#101010", layers: [] };
      const inserted = { ...initial, scenes: [intro, ...initial.scenes] };

      const selection = Schema.Struct({
        composition: LiveComposition,
        selections: Schema.Array(
          Schema.Struct({
            scenes: Schema.Array(Schema.String),
            range: Schema.Struct({ from: Schema.Int, until: Schema.Int }),
            region: Schema.Struct({ at: Schema.Finite }),
            layers: Schema.Array(Schema.Struct({ sceneId: Schema.String, layerId: Schema.String })),
          }),
        ),
      });

      const moved = yield* server.call(
        "compose",
        { id, film: inserted, revision: first.composition.revision },
        selection,
      );

      expect(moved.selections).toEqual([
        {
          scenes: ["middle"],
          range: { from: 450, until: 480 },
          region: { at: 15.1 },
          layers: [{ sceneId: "middle", layerId: "title" }],
        },
      ]);
      const substitute = { ...initial.scenes[1]!, id: "other" };

      const changed = yield* server.call(
        "compose",
        {
          id,
          revision: moved.composition.revision,
          film: {
            ...inserted,
            scenes: inserted.scenes.map((s) => (s.id === "middle" ? substitute : s)),
          },
        },
        selection,
      );

      expect(changed.selections).toEqual([]);

      const conflict = yield* Effect.flip(
        server.call(
          "compose",
          {
            id,
            revision: changed.composition.revision,
            patch: {
              feedbackId: feedback.id,
              range: { from: 360, until: 390 },
              scenes: [initial.scenes[0]!],
            },
          },
          Schema.Struct({ updated: Schema.Unknown }),
        ),
      );

      expect(conflict.message).toContain("selection");
    }),
  15000,
);

it.live(
  "an agent edits only the marked frames and one undo restores the complete pre-command shot",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Agent cuts" });
      const { id } = item;
      yield* upToDateAgents;
      const server = yield* mcpServer(ws.root);
      const film = title(18);
      const { composition } = yield* server.call("compose", { id, film }, Doc);

      const { feedback } = yield* addFeedback(id, {
        body: "Remove a second from the middle",
        timecode: 13,
        end: 14,
      });

      const revision = composition.revision;
      const result = Schema.Struct({ updated: Schema.Struct({ revision: Schema.String }) });
      const command = { kind: "delete", range: { from: 390, until: 420 }, feedbackId: feedback.id };

      const rejected = yield* Effect.flip(
        server.call(
          "compose",
          { id, revision, command: { ...command, range: { from: 360, until: 420 } } },
          result,
        ),
      );

      expect(rejected.message).toContain("selection");
      const { updated } = yield* server.call("compose", { id, revision, command }, result);
      const current = yield* server.call("compose", { id }, Doc);
      expect(current.composition.revision).toBe(updated.revision);
      expect(current.composition.film.scenes.map((s) => s.frames)).toEqual([360, 30, 30, 450]);
      expect((yield* getItem(id)).media).toHaveLength(0);
      expect((yield* readHistory(item)).versions.at(-1)?.feedbackId).toBe(feedback.id);
      yield* undo(id);
      expect(yield* loadFilm(item)).toEqual(film);
    }),
);
