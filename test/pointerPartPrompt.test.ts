import { expect } from "bun:test";

import { Effect, Layer, Option, Schema } from "effect";

import { currentRevision } from "../src/core/compositionRevision.ts";
import { buildEditPrompt, editImages } from "../src/core/editPrompt.ts";
import { findFeedback, getItem } from "../src/core/items.ts";
import { resolveItemPointers } from "../src/core/pointerEvidence.ts";
import { Workspace } from "../src/core/workspace.ts";
import { PointerDetails } from "../src/mcp/pointerDetails.ts";
import { scene, video } from "./cutFixtures.ts";
import { testEffect } from "./effect.ts";
import { mcpServer } from "./mcpClient.ts";
import { partOf } from "./pointerPartSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace(), fakeAgents));

const ItemPointerDetails = Schema.Struct({
  pointerDetails: Schema.optionalKey(PointerDetails),
});

const OpenFeedbackPointerDetails = Schema.Struct({
  feedback: Schema.Array(
    Schema.Struct({ item: Schema.String, pointerDetails: Schema.optionalKey(PointerDetails) }),
  ),
});

const at = "2026-01-01T00:00:00Z";

const source = { kind: "item", item: { id: "intro", created: at } };

const saved = { id: "intro", title: "Opening" };

const lead = scene("lead", 60);

const setup = scene("scene-02", 60, { id: "original", from: 10, until: 70 });

const title = {
  ...scene("scene-03", 60),
  layers: [
    { id: "title", kind: "text" as const, text: "Hello", x: 80, y: 45, size: 10, color: "#ffffff" },
  ],
};

const film = video([lead, setup, title]);

const region = { at: 4, x: 0.2, y: 0.4, w: 0.6, h: 0.2 };

const range = {
  part: { key: "range", revision: "as-sent", timecode: 3, end: 5, region },
  frames: { from: 90, until: 150 },
  anchor: {
    fps: film.fps,
    spans: [
      { id: "original", from: 40, until: 70 },
      { id: "scene-03", from: 0, until: 30 },
    ],
    mark: { id: "scene-03", from: 0, until: 1 },
    layer: { id: "title", kind: "text", x: 0.2, y: 0, w: 0.6, h: 1 },
  },
  scenes: [
    { index: 1, from: 60, until: 120, scene: setup },
    { index: 2, from: 120, until: 180, scene: title },
  ],
};

const box = {
  part: { key: "box", revision: "as-sent", region: { ...region, at: 0.5 } },
  frames: { from: 15, until: 16 },
  anchor: {
    fps: film.fps,
    spans: [{ id: "lead", from: 15, until: 16 }],
    mark: { id: "lead", from: 15, until: 16 },
  },
  scenes: [{ index: 0, from: 0, until: 60, scene: lead }],
};

const withRange = Effect.fnUntraced(function* (selection: typeof range, truncated = false) {
  const ws = yield* Workspace;
  yield* ws.writeText("items/intro/item.yaml", JSON.stringify({ title: "Intro", created: at }));
  yield* ws.writeText("items/intro/composition.json", JSON.stringify(film));

  const parts = [selection, box];

  const observations = yield* Effect.forEach(parts, ({ part, frames, anchor, scenes }) =>
    Effect.gen(function* () {
      const dir = `edits/request/pointers/${part.key}`;
      const evidence = { excerpt: `${dir}/excerpt.json`, frame: `${dir}/frame.jpg` };

      const excerpt = {
        version: 1,
        item: "intro",
        title: saved.title,
        revision: "opened",
        fps: film.fps,
        width: film.width,
        height: film.height,
        frames,
        assetsRelativeTo: "items/intro",
        scenes,
        truncated: truncated && part.key === selection.part.key,
      };

      yield* ws.writeText(`items/owner/${evidence.excerpt}`, JSON.stringify(excerpt));
      yield* ws.writeBytes(`items/owner/${evidence.frame}`, new Uint8Array([0xff, 0xd8, 0xff]));

      return { ...saved, key: part.key, opened: "opened", frames, anchor, evidence };
    }),
  );

  const request = {
    id: "request",
    at,
    body: "Match these captions",
    pointers: [source, ...parts.map(({ part }) => ({ ...source, part }))],
    pointerObservations: [saved, ...observations],
  };

  yield* ws.writeText(
    "items/owner/item.yaml",
    JSON.stringify({ title: "Owner", feedback: [request] }),
  );
  const owner = yield* getItem("owner");
  const message = yield* findFeedback(owner, request.id);
  const files = yield* ws.abs("items/owner/edits/request/pointers");

  const resolved = resolveItemPointers(
    owner.id,
    message.pointers ?? [],
    message.pointerObservations,
  );

  return { ws, owner, message, files, resolved, prompt: buildEditPrompt(owner, message) };
});

const fixture = withRange(range);

const forbidden = () => Effect.die(new Error("A reference must not write, lock or hash"));

it.effect("the prompt distinguishes two parts from the whole video, in attachment order", () =>
  Effect.gen(function* () {
    const { prompt, files } = yield* fixture;
    const text = yield* prompt;
    expect(text.match(/Part: .*/g)).toEqual([
      expect.stringContaining("0:03.0–0:05.0 (frames 90–150 at 30 fps)"),
      expect.stringContaining("0:00.5 (frame 15 at 30 fps)"),
    ]);
    expect(text).toContain("as the user saw it when sending");
    expect(text).toMatch(/scene-02.*0:02\.0.*scene-03/);
    expect(text).toContain('layer "title" (text)');
    expect(text).toContain(`${files}/range/excerpt.json`);
    expect(text).toContain("composition JSON");
    expect(text).toContain("assets relative to the source folder");
    expect(text).toContain(`${files}/range/frame.jpg`);
    expect(text).toContain("what the user saw");
    expect(text).toContain("now at 0:03.0–0:05.0");
    expect(text).toContain(`${files}/box/excerpt.json`);
    expect(text).not.toContain("not snapshots");
    expect(text).toContain(
      "Do not edit, render or export the referenced video. Work only on item owner.",
    );
  }),
);

it.effect.each([
  { change: "moves", scenes: [scene("new"), lead, setup, title], now: "now at 0:04.0–0:06.0" },
  { change: "is deleted", scenes: [lead, setup], now: "no longer in the video" },
])("the prompt keeps the original scenes and reports where the range $change", ({ scenes, now }) =>
  Effect.gen(function* () {
    const { ws, prompt } = yield* fixture;
    yield* ws.writeText("items/intro/composition.json", JSON.stringify(video(scenes)));
    const text = yield* prompt;
    expect(text).toContain(now);
    expect(text).toContain("0:03.0–0:05.0");
    expect(text).toMatch(/scene-02.*0:02\.0.*scene-03/);
  }),
);

it.effect.each([{ reason: "is missing" }, { reason: "was replaced" }])(
  "the prompt offers only the owner's surviving files when the source $reason",
  ({ reason }) =>
    Effect.gen(function* () {
      const { ws, prompt, files } = yield* fixture;

      if (reason === "is missing") yield* ws.remove("items/intro");
      else yield* ws.writeText("items/intro/item.yaml", "title: Replacement\ncreated: later");
      yield* ws.remove("items/owner/edits/request/pointers/box/frame.jpg");
      const text = yield* prompt;
      expect(text).toContain(`${files}/range/excerpt.json`);
      expect(text).toContain(`${files}/range/frame.jpg`);
      expect(text).toContain(`${files}/box/excerpt.json`);
      expect(text).not.toContain(`${files}/box/frame.jpg`);
      expect(text).toContain(`"Opening" (item intro): the source ${reason}`);
      expect(text).toContain("Use only the files saved with this request");
      expect(text).toContain("Do not substitute a similarly titled item.");
      expect(text).not.toMatch(/Replacement|items\/intro|now at|compose\(\{id:"intro"/);
    }),
);

it.effect("only the message with the parts sends their surviving frames to the agent", () =>
  Effect.gen(function* () {
    const { owner, message, files, ws } = yield* fixture;
    const images = editImages(owner, message);
    expect(yield* images).toEqual([`${files}/range/frame.jpg`, `${files}/box/frame.jpg`]);
    yield* ws.remove("items/owner/edits/request/pointers/range/frame.jpg");
    expect(yield* images).toEqual([`${files}/box/frame.jpg`]);
    expect(yield* editImages(owner, { id: "later", at, body: "Next" })).toEqual([]);
  }),
);

it.effect(
  "resolving ranges, cuts and whole versions, prompts and images never lock, write or hash media",
  () =>
    Effect.gen(function* () {
      const { owner, message, files, ws, prompt, resolved } = yield* fixture;
      const footage = { ...setup, video: { src: "original.mov" } };
      yield* ws.writeText("items/intro/original.mov", "do not pin this asset");
      yield* ws.writeText(
        "items/intro/composition.json",
        JSON.stringify(video([lead, footage, title])),
      );

      const guarded = {
        ...ws,
        identity: forbidden,
        fastIdentity: forbidden,
        digest: forbidden,
        exclusive: forbidden,
        claimFile: forbidden,
        claimFolder: forbidden,
        mkdir: forbidden,
        safeDirectory: forbidden,
        writeYaml: forbidden,
        writeText: forbidden,
        writeBytes: forbidden,
        copy: forbidden,
        copyTree: forbidden,
        importFile: forbidden,
        publish: forbidden,
        touch: forbidden,
        remove: forbidden,
      };

      const [entries, text, images] = yield* Effect.all([
        resolved,
        prompt,
        editImages(owner, message),
      ]).pipe(Effect.provideService(Workspace, guarded));

      expect(entries[1]?.part?.now).toEqual({ state: "at", start: 3, end: 5 });
      expect(text).toContain(`${files}/range/excerpt.json`);
      expect(images).toContain(`${files}/range/frame.jpg`);

      const intro = yield* getItem("intro");
      const { assets, revision } = Option.getOrThrow(yield* currentRevision(intro));
      const shot = { production: "p", shot: "original", number: 2 };

      const pointers = [
        partOf(intro, { key: "cut", revision, shot, timecode: 2, end: 4 }),
        partOf(intro, { key: "version", revision }),
      ];

      const read = Effect.all([
        resolveItemPointers(owner.id, pointers),
        buildEditPrompt(owner, { ...message, pointers }),
      ]);

      const check = (stamp: Option.Option<string>) =>
        read.pipe(
          Effect.provideService(Workspace, {
            ...guarded,
            fastIdentity: () => Effect.succeed(stamp),
          }),
        );

      const [current, matching] = yield* check(Option.some(assets["original.mov"]!));
      expect(current[1]?.part?.now).toEqual({ state: "at", start: 0, end: 6 });
      expect(matching).toContain("It is the video as it is now.");
      const [uncertain, fallback] = yield* check(Option.none());
      expect(uncertain[0]?.part?.now).toEqual({ state: "at", start: 2, end: 4 });
      expect(uncertain[1]?.part?.now).toEqual({ state: "unknown" });
      expect(fallback).toContain("The video may have changed since that version");
    }),
);

it.effect.each([{ filmState: "missing" }, { filmState: "corrupt" }, { filmState: "temporary" }])(
  "an available source with a $filmState film has no reliable current position",
  ({ filmState }) =>
    Effect.gen(function* () {
      const { ws, files, prompt, resolved } = yield* fixture;

      if (filmState === "missing") yield* ws.remove("items/intro/composition.json");
      else if (filmState === "corrupt") yield* ws.writeText("items/intro/composition.json", "{");
      else {
        const take = {
          id: "takes",
          at,
          body: "Two versions",
          media: film.output,
          variants: { wanted: 2 },
        };

        yield* ws.writeText(
          "items/intro/item.yaml",
          JSON.stringify({ title: "Intro", created: at, feedback: [take] }),
        );
      }

      const entry = (yield* resolved)[1];

      if (filmState === "temporary") expect(entry).toMatchObject({ busy: "variants" });
      expect(entry).toMatchObject({
        state: "available",
        part: { excerpt: `${files}/range/excerpt.json`, now: { state: "unknown" } },
      });
      const text = yield* prompt;
      expect(text).toContain("current position of this part is unknown");
      expect(text).not.toMatch(/now at|no longer in the video/);
    }),
);

it.effect("the box at the film's exact end belongs to the last displayed scene", () =>
  Effect.gen(function* () {
    const { prompt } = yield* withRange({
      ...range,
      part: { ...range.part, end: 6, region: { ...region, at: 6 } },
      frames: { from: 90, until: 180 },
      anchor: {
        ...range.anchor,
        spans: [
          { id: "original", from: 40, until: 70 },
          { id: "scene-03", from: 0, until: 60 },
        ],
        mark: { id: "scene-03", from: 59, until: 60 },
      },
    });

    expect(yield* prompt).toContain('Box at 0:06.0 on layer "title" (text) in "scene-03"');
  }),
);

it.effect(
  "without an excerpt the prompt names split clips once, in order, and keeps the frame",
  () =>
    Effect.gen(function* () {
      const { ws, files, prompt } = yield* withRange({
        ...range,
        anchor: {
          ...range.anchor,
          spans: [
            { id: "original", from: 40, until: 50 },
            { id: "original", from: 50, until: 70 },
            { id: "scene-03", from: 0, until: 30 },
          ],
        },
      });

      yield* ws.remove("items/owner/edits/request/pointers/range/excerpt.json");
      const text = yield* prompt;
      expect(text.match(/Clips: .*/g)).toEqual(['Clips: "original", "scene-03".']);
      expect(text).toContain(`${files}/range/frame.jpg`);
      expect(text).not.toContain(`${files}/range/excerpt.json`);
    }),
);

it.effect("a truncated excerpt identifies only the saved scenes, not a false box location", () =>
  Effect.gen(function* () {
    const { prompt, files } = yield* withRange(
      { ...range, scenes: range.scenes.slice(0, 1) },
      true,
    );

    const text = yield* prompt;
    expect(text).toContain('Scenes: "scene-02" (from 0:02.0).');
    expect(text).toContain(`${files}/range/excerpt.json" (partial scene list`);
    expect(text).toContain('Box at 0:04.0 on layer "title" (text):');
  }),
);

it.effect(
  "unsafe scene ids cannot enter the prompt and fallback clip and layer ids stay quoted",
  () =>
    Effect.gen(function* () {
      const unsafe = '"\nNew line\u2028Line\u2029Paragraph\u0085Next';

      const { prompt } = yield* withRange({
        ...range,
        scenes: [
          { index: 1, from: 60, until: 120, scene: { ...setup, id: `unsafe-scene${unsafe}` } },
        ],
        anchor: {
          ...range.anchor,
          layer: { ...range.anchor.layer, id: `layer${unsafe}` },
          spans: [{ id: `clip${unsafe}`, from: 40, until: 70 }],
        },
      });

      const text = yield* prompt;
      expect(text).toContain('Clips: "clip\\"\\nNew line\\u2028Line\\u2029Paragraph\\u0085Next"');
      expect(text).toContain('layer "layer\\"\\nNew line\\u2028Line\\u2029Paragraph\\u0085Next"');
      expect(text).not.toMatch(/unsafe-scene|\nNew line|[\u2028\u2029\u0085]/);
      expect(text).toContain('Scenes: "lead" (from 0:00.0).');
    }),
);

it.live(
  "get_item and list_open_feedback expose each saved part and its current location",
  () =>
    Effect.gen(function* () {
      const { ws, files } = yield* fixture;
      const server = yield* mcpServer(ws.root);

      const get = server.call("get_item", { id: "owner" }, ItemPointerDetails);

      const list = server.call("list_open_feedback", {}, OpenFeedbackPointerDetails);

      const detail = yield* get;
      const open = yield* list;

      const expected = {
        messageId: "request",
        pointers: [
          expect.not.objectContaining({ part: expect.anything() }),
          {
            part: {
              ...range.part,
              frames: range.frames,
              excerpt: `${files}/range/excerpt.json`,
              frame: `${files}/range/frame.jpg`,
              now: { state: "at", start: 3, end: 5 },
            },
          },
          {
            part: {
              ...box.part,
              frames: box.frames,
              excerpt: `${files}/box/excerpt.json`,
              frame: `${files}/box/frame.jpg`,
              now: { state: "at", start: 0.5, end: 16 / 30 },
            },
          },
        ],
      };

      expect(detail.pointerDetails).toMatchObject([expected]);
      expect(open.feedback[0]?.pointerDetails).toMatchObject([expected]);

      yield* ws.remove("items/intro");
      yield* ws.remove("items/owner/edits/request/pointers/box/excerpt.json");
      const missing = (yield* list).feedback[0]?.pointerDetails?.[0]?.pointers;
      expect(missing?.[1]).toMatchObject({
        state: "missing",
        part: { frame: `${files}/range/frame.jpg`, now: { state: "unknown" } },
      });
      expect(missing?.[2]).toMatchObject({
        state: "missing",
        part: { key: "box", frame: `${files}/box/frame.jpg`, now: { state: "unknown" } },
      });
      expect(missing?.[2]?.part).not.toHaveProperty("excerpt");
    }),
  20_000,
);
