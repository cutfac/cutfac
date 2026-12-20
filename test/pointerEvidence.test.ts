import { expect } from "bun:test";

import { Effect, FileSystem } from "effect";

import { buildEditPrompt } from "../src/core/editPrompt.ts";
import { addFeedback, createItem } from "../src/core/items.ts";
import { START_PROGRESS } from "../src/core/renderProgress.ts";
import { writeRender } from "../src/core/renderState.ts";
import { Workspace } from "../src/core/workspace.ts";
import { plan, scene, video } from "./cutFixtures.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const forbidden = () => Effect.die(new Error("A reference must not write, lock or hash"));

const requestFor = Effect.fnUntraced(function* (...sources: string[]) {
  const owner = yield* createItem({ title: "Summer" });
  const { item, feedback } = yield* addFeedback(owner.id, { body: "Compare the openings" });
  const pointers = sources.map((id) => ({ kind: "item" as const, item: { id } }));

  return { item, feedback: { ...feedback, pointers } };
});

it.effect(
  "a live reference gives the saved cut, not a draft, without hashing or changing files",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const source = yield* createItem({ title: "Spring" });
      const dir = yield* ws.abs(source.dir);

      const film = video([
        { ...scene("opening", 45), video: { src: "footage.mov" } },
        scene("exit", 30),
      ]);

      const board = { ...plan("opening", "exit"), title: "Arrival" };

      const saved = {
        id: "first",
        feedbackId: "plan",
        index: 0,
        at: "2026-01-01",
        value: { kind: "board", plan: board },
      };

      const book = {
        version: 1,
        created: source.doc.created,
        current: saved.id,
        versions: [
          saved,
          {
            ...saved,
            id: "other",
            value: { kind: "board", plan: { ...board, title: "Other cut" } },
          },
        ],
        drafts: [
          {
            base: saved.id,
            token: "draft",
            value: { kind: "board", plan: { ...board, title: "WIP" } },
          },
        ],
      };

      yield* ws.writeText(`${source.dir}/composition.json`, JSON.stringify(film));
      yield* ws.writeText(`${source.dir}/planning.json`, JSON.stringify(book));
      yield* ws.writeText(`${source.dir}/footage.mov`, "original");
      yield* ws.writeText(`${source.dir}/Output.mp4`, "export");
      yield* ws.writeText(`${source.dir}/cover.png`, "poster");
      yield* addFeedback(source.id, { body: "Try two covers", variants: 2, media: "cover.png" });

      const snapshot = Effect.gen(function* () {
        const files = yield* ws.list(source.dir);

        const contents = yield* Effect.forEach(files, ({ name }) =>
          ws.readText(`${source.dir}/${name}`),
        );

        return { files, contents };
      });

      const before = yield* snapshot;
      const { item, feedback } = yield* requestFor(source.id);

      const text = yield* buildEditPrompt(item, feedback).pipe(
        Effect.provideService(Workspace, {
          ...ws,
          identity: forbidden,
          digest: forbidden,
          exclusive: forbidden,
          claimFile: forbidden,
          writeYaml: forbidden,
          writeText: forbidden,
          writeBytes: forbidden,
          copy: forbidden,
          importFile: forbidden,
          publish: forbidden,
          remove: forbidden,
        }),
      );

      expect(text).toContain(`${dir}/composition.json`);
      expect(text).toContain("2 scenes");
      expect(text).toContain("2.5 s");
      expect(text).toContain("160×90");
      expect(text).toContain('declared output "Output.mp4"');
      expect(text).toContain(`${dir}/Output.mp4`);
      expect(text).toContain("may be older than the composition");
      expect(text).not.toContain("A variants request is in progress");
      expect(text).toContain('board "Arrival"');
      expect(text).toContain("2 shots");
      expect(text).toContain(`${dir}/planning.json`);
      expect(text).toContain('compose({id:"spring"})');
      expect(text).toContain('get_item({id:"spring"})');
      expect(text).not.toMatch(/WIP|Other cut|footage\.mov|"layers"|"shots"|Shot opening/);
      expect(yield* snapshot).toEqual(before);
    }),
);

it.effect(
  "media-only sources prefer a verified video then image; a legacy plan has no file path",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const fs = yield* FileSystem.FileSystem;
      yield* ws.writeText("items/clip/item.yaml", "title: Imported\nstatus: done");
      yield* ws.writeText("items/clip/cover.png", "poster");
      yield* ws.writeText("items/clip/take.mov", "video");
      yield* addFeedback("clip", { body: "Try two new ideas", variants: 2 });
      yield* ws.writeText("items/still/item.yaml", "title: Still");
      yield* fs.symlink(
        yield* ws.abs("items/clip/take.mov"),
        yield* ws.abs("items/still/missing.mp4"),
      );
      yield* ws.writeText("items/still/poster.jpg", "image");
      const idea = { title: "Warm colors", hook: "Red", premise: "Sun", why: "Glow", seconds: 5 };
      yield* ws.writeText(
        "items/pitch/item.yaml",
        JSON.stringify({
          title: "Pitch",
          feedback: [
            {
              id: "concept",
              at: "2026-01-01",
              body: "Ideas",
              creative: { kind: "ideas" },
              status: "resolved",
              resolution: JSON.stringify({ ideas: [idea] }),
            },
          ],
        }),
      );

      const { item, feedback } = yield* requestFor("clip", "still", "pitch");

      const text = yield* buildEditPrompt(item, feedback);

      expect(text).toContain(yield* ws.abs("items/clip/take.mov"));
      expect(text).not.toContain("A variants request is in progress");
      expect(text).toContain(yield* ws.abs("items/still/poster.jpg"));
      expect(text).toContain('ideas "Warm colors"');
      expect(text).toContain('get_item({id:"pitch"})');
      expect(text).not.toMatch(/missing\.mp4|cover\.png|planning\.json|composition\.json/);
    }),
);

it.effect("neither a temporary take nor an incomplete render is a reference output", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const takes = yield* createItem({ title: "Takes" });
    const film = video([scene("temporary")]);
    yield* ws.writeText(`${takes.dir}/composition.json`, JSON.stringify(film));
    yield* ws.writeText(`${takes.dir}/${film.output}`, "first take");
    yield* addFeedback(takes.id, { body: "Two takes", variants: 2, media: film.output });
    const render = yield* createItem({ title: "Rendering" });
    const output = `${render.dir}/partial.mp4`;
    yield* ws.writeText(output, "partial");
    yield* writeRender({
      item: render.id,
      command: "make",
      cwd: render.dir,
      output,
      status: "running",
      first: true,
      progress: START_PROGRESS,
      startedAt: 0,
      owner: process.pid,
      log: [],
    });

    const { item, feedback } = yield* requestFor(takes.id, render.id);
    const text = yield* buildEditPrompt(item, feedback);
    expect(text).toContain('get_item({id:"takes"})');
    expect(text).toContain('get_item({id:"rendering"})');
    expect(text).not.toMatch(/Output\.mp4|partial\.mp4|composition\.json|compose\(\{id:"takes"/);
    expect(text).toContain("A variants request is in progress");
    expect(text).toContain("A render is in progress; its output isn't ready yet.");
  }),
);

it.effect(
  "an unrendered film never offers raw footage and a stopped retry keeps its last export",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const film = video([{ ...scene("start"), video: { src: "raw.mov" } }]);
      const fresh = yield* createItem({ title: "Fresh" });
      const stopped = yield* createItem({ title: "Stopped" });

      for (const source of [fresh, stopped]) {
        yield* ws.writeText(`${source.dir}/composition.json`, JSON.stringify(film));
        yield* ws.writeText(`${source.dir}/raw.mov`, "source");
      }

      const output = `${stopped.dir}/${film.output}`;
      yield* ws.writeText(output, "previous export");
      yield* writeRender({
        item: stopped.id,
        command: "make",
        cwd: stopped.dir,
        output,
        status: "stopped",
        first: false,
        progress: START_PROGRESS,
        startedAt: 0,
        owner: process.pid,
        log: [],
      });

      const { item, feedback } = yield* requestFor(fresh.id, stopped.id);
      const text = yield* buildEditPrompt(item, feedback);
      expect(text.split("\n").filter((line) => line.includes("Output video:"))).toEqual([
        expect.stringContaining(yield* ws.abs(output)),
      ]);
    }),
);

it.effect(
  "a bad composition, plan or media file leaves other evidence readable and reports the gap",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const fs = yield* FileSystem.FileSystem;
      const broken = yield* createItem({ title: "Broken" });
      const planOnly = { ...plan("open"), title: "Saved pitch" };
      yield* ws.writeText(`${broken.dir}/composition.json`, "{");
      yield* ws.writeText(
        `${broken.dir}/planning.json`,
        JSON.stringify({
          created: broken.doc.created,
          version: 1,
          current: "saved",
          drafts: [],
          versions: [
            {
              id: "saved",
              feedbackId: "plan",
              index: 0,
              at: "2026-01-01",
              value: { kind: "board", plan: planOnly },
            },
          ],
        }),
      );
      yield* ws.writeText("items/clip/item.yaml", "title: Clip");
      yield* ws.writeText("items/clip/planning.json", "{");
      yield* ws.writeText("items/clip/complete.mov", "master");
      yield* ws.writeText("items/linked/item.yaml", "title: Linked");
      yield* fs.symlink(
        yield* ws.abs("items/clip/complete.mov"),
        yield* ws.abs("items/linked/alias.mov"),
      );

      const { item, feedback } = yield* requestFor(broken.id, "clip", "linked");
      const text = yield* buildEditPrompt(item, feedback);
      expect(text.split("\n")).toEqual(
        expect.arrayContaining([
          expect.stringContaining("composition.json could not be read"),
          expect.stringContaining('board "Saved pitch"'),
          expect.stringContaining("planning.json could not be read"),
          expect.stringContaining(yield* ws.abs("items/clip/complete.mov")),
          expect.stringContaining("Output media could not be read"),
        ]),
      );
    }),
);
