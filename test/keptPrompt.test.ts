import { expect } from "bun:test";

import { Effect, FileSystem } from "effect";

import { buildEditPrompt, editImages, followUpPrompt } from "../src/core/editPrompt.ts";
import { createItem, getItem, updateItem } from "../src/core/items.ts";
import { changeKept } from "../src/core/keptStore.ts";
import type { Feedback, FollowUp, ItemPointer } from "../src/core/schema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

const at = "2026-01-01T00:00:00Z";

const HEADER = "References kept on this video (every run; the user manages them):";

const to = (id: string, created?: string): ItemPointer => ({
  kind: "item",
  item: created === undefined ? { id } : { id, created },
});

const keptBlock = (prompt: string) => {
  const lines = prompt.split("\n");
  const start = lines.indexOf(HEADER);

  return start === -1 ? [] : lines.slice(start - 2, lines.indexOf("", start));
};

it.effect("a root prompt lists the kept videos as they are now, after the sources, once", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const owner = yield* createItem({ title: "Owner" });
    const attached = yield* createItem({ title: "Attached" });
    const live = yield* createItem({ title: "Live" });
    const gone = yield* createItem({ title: "Gone" });
    const swapped = yield* createItem({ title: "Swapped" });

    yield* updateItem(owner.id, { sources: [{ url: "https://example.com/brand" }] });
    yield* Effect.forEach([attached, live, gone, swapped], (video) =>
      changeKept(owner.id, { add: to(video.id) }),
    );
    yield* updateItem(live.id, { title: "Live now" });
    yield* ws.remove(gone.dir);
    yield* ws.writeText(
      `${swapped.dir}/item.yaml`,
      JSON.stringify({ title: "Other", created: "2027-01-01T00:00:00.000Z" }),
    );

    const followUp: FollowUp = { id: "later", at, body: "Also the color" };

    const request: Feedback = {
      id: "request",
      at,
      body: "Match the pace",
      status: "open",
      author: "you",
      pointers: [to(attached.id, attached.doc.created)],
      pointerObservations: [{ id: attached.id, title: "Attached" }],
      followUps: [followUp],
    };

    const item = yield* getItem(owner.id);
    const prompt = yield* buildEditPrompt(item, request);

    expect(keptBlock(prompt)).toStrictEqual([
      "- https://example.com/brand (a web page)",
      "",
      HEADER,
      `- "Live now" (item ${live.id}): drafting, folder ${JSON.stringify(yield* ws.abs(live.dir))}`,
      `  Read with get_item({id:${JSON.stringify(live.id)}}).`,
      `- "Gone" (item ${gone.id}): can't be found; don't substitute a similarly titled item.`,
      `- "Swapped" (item ${swapped.id}): can't be found; don't substitute a similarly titled item.`,
    ]);
    expect(prompt.split(HEADER)).toHaveLength(2);
    expect(prompt.split(`(item ${attached.id})`)).toHaveLength(2);
    expect(yield* followUpPrompt(item, followUp)).not.toContain(HEADER);

    yield* ws.writeText(`${owner.dir}/pointers.json`, "{ not json");
    expect(yield* buildEditPrompt(item, request)).not.toContain(HEADER);
  }),
);

it.effect("a kept video whose folder was renamed by case is described as it is now", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const fs = yield* FileSystem.FileSystem;
    const owner = yield* createItem({ title: "Owner" });
    const clip = yield* createItem({ title: "Clip", id: "clip영상" });

    // A disk that tells case apart opens each folder by one spelling only.
    if (!(yield* ws.exists("items/CLIP영상/item.yaml"))) return;

    yield* changeKept(owner.id, { add: to(clip.id) });
    yield* fs.rename(yield* ws.abs(clip.dir), yield* ws.abs("items/Clip영상"));

    const request: Feedback = { id: "request", at, body: "Again", status: "open", author: "you" };
    const prompt = yield* buildEditPrompt(yield* getItem(owner.id), request);

    expect(keptBlock(prompt).slice(3)).toStrictEqual([
      `- "Clip" (item Clip영상): drafting, folder ${JSON.stringify(yield* ws.abs("items/Clip영상"))}`,
      `  Read with get_item({id:"Clip영상"}).`,
    ]);
  }),
);

it.effect("a request on an item named in another case finds the files saved with its parts", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const owner = yield* createItem({ title: "Owner" });
    const source = yield* createItem({ title: "Source" });

    // A disk that tells case apart opens each folder by one spelling only.
    if (!(yield* ws.exists("items/OWNER/item.yaml"))) return;

    const saved = "edits/request/pointers/range";
    const evidence = { excerpt: `${saved}/excerpt.json`, frame: `${saved}/frame.jpg` };

    yield* ws.writeText(`${owner.dir}/${evidence.excerpt}`, "{}");
    yield* ws.writeBytes(`${owner.dir}/${evidence.frame}`, new Uint8Array([0xff, 0xd8, 0xff]));

    const request: Feedback = {
      id: "request",
      at,
      body: "Like this part",
      status: "open",
      author: "you",
      pointers: [
        {
          ...to(source.id, source.doc.created),
          part: { key: "range", revision: "r", timecode: 1 },
        },
      ],
      pointerObservations: [{ id: source.id, title: "Source", key: "range", evidence }],
    };

    const named = yield* getItem("OWNER");
    const files = yield* ws.abs(`${owner.dir}/${saved}`);
    const prompt = yield* buildEditPrompt(named, request);

    expect(yield* editImages(named, request)).toStrictEqual([`${files}/frame.jpg`]);
    expect(prompt).toContain(`${files}/excerpt.json`);
    expect(prompt).toContain(`${files}/frame.jpg`);
  }),
);

it.effect("a video attached and kept, then renamed by case, is described once, as it is now", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const fs = yield* FileSystem.FileSystem;
    const owner = yield* createItem({ title: "Owner" });
    const clip = yield* createItem({ title: "Clip", id: "clip영상" });

    // A disk that tells case apart opens each folder by one spelling only.
    if (!(yield* ws.exists("items/CLIP영상/item.yaml"))) return;

    yield* changeKept(owner.id, { add: to(clip.id) });
    yield* fs.rename(yield* ws.abs(clip.dir), yield* ws.abs("items/Clip영상"));

    const request: Feedback = {
      id: "request",
      at,
      body: "Again",
      status: "open",
      author: "you",
      pointers: [to(clip.id, clip.doc.created)],
      pointerObservations: [{ id: clip.id, title: "Clip" }],
    };

    const prompt = yield* buildEditPrompt(yield* getItem(owner.id), request);
    const folder = JSON.stringify(yield* ws.abs("items/Clip영상"));

    expect(prompt).not.toContain(HEADER);
    expect(prompt.split("\n").filter((line) => line.includes("(item "))).toStrictEqual([
      `- "Clip" (item Clip영상): drafting, folder ${folder}`,
    ]);
  }),
);
