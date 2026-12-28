import { expect } from "bun:test";

import { Effect, Layer, Option, Schema } from "effect";

import { resolveAnchor } from "../src/core/clipSelection.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { Conflict } from "../src/core/errors.ts";
import { findFeedback, getItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { PointerDetails } from "../src/mcp/pointerDetails.ts";
import { scene, video } from "./cutFixtures.ts";
import { testEffect } from "./effect.ts";
import { mcpServer } from "./mcpClient.ts";
import {
  ask,
  excerptAt,
  partOf,
  refusal,
  snapshot,
  storyFilm,
  storySource,
} from "./pointerPartSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Cut parts"), fakeAgents));

const ItemPointerDetails = Schema.Struct({
  pointerDetails: Schema.optionalKey(PointerDetails),
});

const OpenFeedbackPointerDetails = Schema.Struct({
  feedback: Schema.Array(
    Schema.Struct({ item: Schema.String, pointerDetails: Schema.optionalKey(PointerDetails) }),
  ),
});

it.live("the saved cut uses the source plan's numbers and the picked version's frames", () =>
  Effect.gen(function* () {
    const { owner, b, revision, several } = yield* storySource();
    yield* saveFilm(b, video([scene("replacement")]), revision);
    const before = yield* snapshot(b.dir);
    const rest = several.shot.rest.map((entry) => ({ ...entry, number: 8 }));
    const shot = { ...several.shot, number: 9, rest };
    const { feedback } = yield* ask(owner, [partOf(b, { ...several, shot })]);
    const stored = yield* findFeedback(yield* getItem(owner.id), feedback.id);

    expect(stored.pointers?.[0]?.part).toStrictEqual(several);
    const seen = stored.pointerObservations![0]!;

    expect(Option.getOrThrow(resolveAnchor(storyFilm, seen.anchor!)).range).toEqual({
      from: 30,
      until: 180,
    });

    const excerpt = yield* excerptAt(owner, seen.evidence!.excerpt);
    expect(excerpt.scenes.map((entry) => entry.scene.id)).toEqual(["intro", "hero", "end"]);
    expect(yield* snapshot(b.dir)).toStrictEqual(before);
  }),
);

it.live("a cut tolerates one frame on each edge without changing the marked range", () =>
  Effect.gen(function* () {
    const { owner, b, cut } = yield* storySource();
    const part = { ...cut, timecode: 89 / 30, end: 151 / 30, shot: { ...cut.shot, number: 7 } };
    const { feedback } = yield* ask(owner, [partOf(b, part)]);
    expect(feedback.pointers?.[0]?.part?.shot).toEqual(cut.shot);
    expect(feedback.pointerObservations?.[0]?.frames).toEqual({ from: 89, until: 151 });
  }),
);

it.effect.each([
  {
    edge: "end",
    film: video([scene("hero"), scene("tail", 30, { id: "hero", from: 45, until: 75 })]),
    frames: { from: 0, until: 31 },
    ref: { piece: { index: 1, count: 2 } },
  },
  {
    edge: "start",
    film: video([
      scene("intro"),
      scene("hero"),
      scene("return", 30, { id: "intro", from: 30, until: 60 }),
    ]),
    frames: { from: 29, until: 90 },
    ref: { rest: [{ shot: "intro", number: 2 }] },
  },
])(
  "a one-frame overhang at the $edge does not select a neighbouring piece",
  ({ film, frames, ref }) =>
    Effect.gen(function* () {
      const { owner, b, cut } = yield* storySource(film);
      const shot = { ...cut.shot, ...ref };
      const part = { ...cut, timecode: frames.from / 30, end: frames.until / 30, shot };
      const { feedback } = yield* ask(owner, [partOf(b, part)]);
      expect(feedback.pointers?.[0]?.part?.shot).toStrictEqual(shot);
      expect(feedback.pointerObservations?.[0]?.frames).toEqual(frames);
    }),
);

it.live("a sub-frame range at the start of a cut still selects its first frame", () =>
  Effect.gen(function* () {
    const { owner, b, cut } = yield* storySource();
    const { feedback } = yield* ask(owner, [partOf(b, { ...cut, end: 3 + 1e-10 })]);
    expect(feedback.pointerObservations?.[0]?.frames).toEqual({ from: 90, until: 91 });
  }),
);

it.live("the picked film determines the piece index and count, not the sent values", () =>
  Effect.gen(function* () {
    const tail = scene("tail", 30, { id: "hero", from: 60, until: 90 });
    const { owner, b, cut, revision } = yield* storySource(video([...storyFilm.scenes, tail]));
    yield* saveFilm(b, storyFilm, revision);
    const shot = { ...cut.shot, piece: { index: 1, count: 3 } };
    const part = partOf(b, { ...cut, shot, timecode: 209 / 30, end: 241 / 30 });
    const { feedback } = yield* ask(owner, [part]);
    const stored = yield* findFeedback(yield* getItem(owner.id), feedback.id);
    expect(stored.pointers?.[0]?.part?.shot).toEqual({
      ...cut.shot,
      piece: { index: 2, count: 2 },
    });
  }),
);

it.live("a cut with a single piece drops a stale piece label", () =>
  Effect.gen(function* () {
    const { owner, b, cut } = yield* storySource();
    const shot = { ...cut.shot, piece: { index: 2, count: 2 } };
    const { feedback } = yield* ask(owner, [partOf(b, { ...cut, shot })]);
    expect(feedback.pointers?.[0]?.part?.shot).toStrictEqual(cut.shot);
  }),
);

it.live("one piece cannot span two adjacent runs split in source time", () =>
  Effect.gen(function* () {
    const tail = scene("tail", 30, { id: "hero", from: 45, until: 75 });
    const { owner, b, cut } = yield* storySource(video([scene("hero"), tail]));
    const shot = { ...cut.shot, piece: { index: 1, count: 2 } };
    const part = partOf(b, { ...cut, shot, timecode: 0, end: 2 });

    expect(yield* refusal(owner, [part])).toStrictEqual(
      new Conflict({ message: "That cut of B has changed. Drag it again." }),
    );
  }),
);

it.effect.each([
  { change: "moved start", timecode: 88 / 30, end: 5 },
  { change: "moved end", timecode: 3, end: 152 / 30 },
  { change: "range past the film", timecode: 8, end: 9 },
  { change: "gap between named cuts", timecode: 1, end: 6, first: "intro", next: "end" },
  { change: "missing second cut", timecode: 3, end: 5, next: "absent" },
  { change: "second cut only outside the range", timecode: 3, end: 5, next: "end" },
  { change: "reversed cut order", timecode: 1, end: 5, next: "intro" },
  { change: "cut missing from the source plan", timecode: 6, end: 7, first: "extra" },
])("a $change conflicts before the request is stored", ({ timecode, end, first, next }) =>
  Effect.gen(function* () {
    const { owner, b, cut } = yield* storySource();

    const shot = {
      ...cut.shot,
      shot: first ?? cut.shot.shot,
      ...(next !== undefined && { rest: [{ shot: next, number: 4 }] }),
    };

    const part = partOf(b, { ...cut, timecode, end, shot });

    expect(yield* refusal(owner, [part])).toStrictEqual(
      new Conflict({ message: "That cut of B has changed. Drag it again." }),
    );
    expect((yield* getItem(owner.id)).doc.feedback).toHaveLength(0);
  }),
);

it.live(
  "get_item and list_open_feedback return the normalized cut and the whole version's duration",
  () =>
    Effect.gen(function* () {
      const { owner, b, cut, revision } = yield* storySource();

      const { feedback } = yield* ask(owner, [
        partOf(b, { ...cut, shot: { ...cut.shot, number: 8 } }),
        partOf(b, { key: "version", revision }),
      ]);

      const ws = yield* Workspace;
      const server = yield* mcpServer(ws.root);

      const details = yield* server.call("get_item", { id: owner.id }, ItemPointerDetails);

      const open = yield* server.call("list_open_feedback", {}, OpenFeedbackPointerDetails);

      const expected = [
        {
          messageId: feedback.id,
          pointers: [
            { part: { shot: cut.shot } },
            { part: { now: { state: "at", start: 0, end: 7 } } },
          ],
        },
      ];

      expect(details.pointerDetails).toMatchObject(expected);
      expect(open.feedback.find((entry) => entry.item === owner.id)?.pointerDetails).toMatchObject(
        expected,
      );
    }),
  20_000,
);

it.live("a whole saved version keeps every scene and no anchor without writing to the source", () =>
  Effect.gen(function* () {
    const { owner, b, revision } = yield* storySource();
    yield* saveFilm(b, video([scene("replacement")]), revision);
    const before = yield* snapshot(b.dir);
    const { feedback } = yield* ask(owner, [partOf(b, { key: "version", revision })]);
    const stored = yield* findFeedback(yield* getItem(owner.id), feedback.id);
    const seen = stored.pointerObservations![0]!;

    expect(seen).not.toHaveProperty("anchor");
    expect(seen.frames).toEqual({ from: 0, until: 210 });
    const excerpt = yield* excerptAt(owner, seen.evidence!.excerpt);
    expect(excerpt.scenes.map((entry) => entry.scene)).toEqual([...storyFilm.scenes]);
    expect(excerpt.truncated).toBe(false);
    expect(yield* snapshot(b.dir)).toStrictEqual(before);
  }),
);
