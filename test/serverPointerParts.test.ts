import { describe, expect } from "bun:test";

import { Effect, Layer, Schema } from "effect";

import { defineScene, defineVideo } from "../src/core/composition.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { type Item, addFeedback, createItem, getItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf, jsonOf } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Pointer parts over HTTP"), fakeAgents));

const film = defineVideo({
  version: 1,
  width: 160,
  height: 90,
  fps: { num: 30, den: 1 },
  output: "Master.mp4",
  scenes: [
    defineScene({ id: "scene-01", frames: 30, background: "#111111", layers: [] }),
    defineScene({ id: "scene-02", frames: 30, background: "#222222", layers: [] }),
  ],
});

const editable = Effect.fnUntraced(function* (title: string) {
  const created = yield* createItem({ title });
  const revision = yield* saveFilm(created, film, undefined);

  return { item: yield* getItem(created.id), revision };
});

// A type, not an interface, so the request body stays a JsonObject.
type SentPart = {
  readonly key: string;
  readonly revision: string;
  readonly timecode: number;
  readonly end?: number;
};

const partOf = (source: Item, part: SentPart) => ({
  kind: "item" as const,
  item: { id: source.id, created: source.doc.created ?? "" },
  part,
});

const Receipt = Schema.Struct({ feedbackId: Schema.String });

/** The same refusal from the comment route and the edit route. */
const refused = (status: number, error: string) => [
  [status, { error }],
  [status, { error }],
];

describe("parts of another video over HTTP", () => {
  it.live("a comment and an edit request with a part keep its excerpt in their folders", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const server = yield* boardServer();
      const owner = yield* createItem({ title: "Clip" });
      const { item: b, revision } = yield* editable("B");
      const part = { key: "k", revision, timecode: 1, end: 1.5 };
      const body = { body: "Like this", pointers: [partOf(b, part)] };

      const comment = yield* server.sendJson("POST", `/api/item/feedback?id=${owner.id}`, body);

      const edit = yield* server.sendJson("POST", `/api/item/edit?id=${owner.id}`, {
        ...body,
        agent: "queue",
      });

      expect([comment.status, edit.status]).toEqual([200, 200]);
      const { feedbackId } = yield* decodedOf(Receipt, edit);
      const stored = (yield* getItem(owner.id)).doc.feedback;
      const ids = stored.map(({ id }) => id);

      expect(ids).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
      expect(ids[1]).toBe(feedbackId);

      for (const { id, pointers, pointerObservations } of stored) {
        const excerpt = `edits/${id}/pointers/k/excerpt.json`;

        expect(pointers).toStrictEqual([partOf(b, part)]);
        expect(pointerObservations).toMatchObject([
          { id: b.id, title: "B", key: "k", opened: revision, frames: { from: 30, until: 45 } },
        ]);
        expect(pointerObservations?.[0]?.evidence).toStrictEqual({ excerpt });
        expect(yield* ws.exists(`${owner.dir}/${excerpt}`)).toBe(true);
      }
    }),
  );

  it.live("a part that can't be admitted is refused with its reason and changes nothing", () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const server = yield* boardServer();
      const owner = yield* createItem({ title: "Owner" });
      const { item: b, revision } = yield* editable("B");
      const clip = yield* createItem({ title: "Clip" });

      yield* ws.writeBytes(`${clip.dir}/Clip.mp4`, new Uint8Array([0, 0, 0, 24]));
      const before = (yield* getItem(owner.id)).doc;

      const send = Effect.fnUntraced(function* (pointer: ReturnType<typeof partOf>) {
        const body = { body: "Like this", pointers: [pointer] };
        const path = `?id=${owner.id}`;
        const comment = yield* server.sendJson("POST", `/api/item/feedback${path}`, body);

        const edit = yield* server.sendJson("POST", `/api/item/edit${path}`, {
          ...body,
          agent: "queue",
        });

        return [
          [comment.status, yield* jsonOf(comment)],
          [edit.status, yield* jsonOf(edit)],
        ];
      });

      expect(yield* send(partOf(b, { key: "k", revision: "gone", timecode: 0 }))).toStrictEqual(
        refused(409, "That version of B can't be opened anymore. Drag the part again."),
      );
      expect(yield* send(partOf(clip, { key: "k", revision, timecode: 0 }))).toStrictEqual(
        refused(400, "Only an editable video can be pointed at in part: Clip"),
      );
      expect(yield* send(partOf(b, { key: "k", revision, timecode: 2 }))).toStrictEqual(
        refused(400, "That part is outside B"),
      );

      yield* addFeedback(b.id, { body: "Make three", variants: 3 });

      expect(yield* send(partOf(b, { key: "k", revision, timecode: 0 }))).toStrictEqual(
        refused(409, "B is making versions right now. Drag the part again after one is picked."),
      );
      expect((yield* getItem(owner.id)).doc).toStrictEqual(before);
      expect(yield* ws.exists(`${owner.dir}/edits`)).toBe(false);
    }),
  );
});
