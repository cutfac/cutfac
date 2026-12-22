import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";

import { Effect, Layer, Match, Ref, Schema } from "effect";

import { liveComposition, saveFilm } from "../src/core/compositionStore.ts";
import { updateDetails } from "../src/core/history.ts";
import { loadHistory } from "../src/core/historyStore.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { changeKept } from "../src/core/keptStore.ts";
import { changePlanning } from "../src/core/planningStore.ts";
import { itemReferences, listReferences } from "../src/core/references.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";
import { smallFilm } from "./variantMergeSupport.ts";

const it = testEffect(Layer.merge(tempWorkspace("Revisions"), fakeAgents));

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const Revisions = Schema.Struct({
  item: Schema.String,
  planning: Schema.String,
  history: Schema.String,
  kept: Schema.String,
});

const Stale = Schema.Struct({
  error: Schema.String,
  stale: Schema.Struct({ part: Schema.String, current: Schema.String }),
});

const replacement = "2031-01-01T00:00:00.000Z";

const replacedDoc = `title: Harbor\nstatus: drafting\ncreated: ${replacement}\n`;

const replaceOwner = (dir: string) =>
  Effect.flatMap(Workspace, (ws) => ws.writeText(`${dir}/item.yaml`, replacedDoc));

const refused = Effect.fnUntraced(function* (response: Response) {
  expect(response.status).toBe(409);
  expect((yield* decodedOf(Stale, response)).stale).toEqual({
    part: "owner",
    current: replacement,
  });
});

for (const route of ["composition", "composition/command"]) {
  it.live(`${route} refuses the previous owner even when the film revision matches`, () =>
    Effect.gen(function* () {
      const server = yield* boardServer();
      const item = yield* createItem({ title: "Harbor" });
      const revision = yield* saveFilm(item, smallFilm("before"), undefined);
      yield* replaceOwner(item.dir);
      const before = yield* liveComposition(item);
      const history = yield* loadHistory(item);

      const change =
        route === "composition"
          ? { film: smallFilm("after") }
          : { command: { kind: "split", at: 15 } };

      const response = yield* server.send(`/api/item/${route}?id=${item.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision, ...change, ifMatch: { owner: item.doc.created } }),
      });

      yield* refused(response);
      expect(yield* liveComposition(item)).toEqual(before);
      expect(yield* loadHistory(item)).toEqual(history);
    }),
  );
}

for (const route of ["media", "references", "references/remove", "references/link"]) {
  it.live(`${route} leaves a replacement owner's files alone`, () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const server = yield* boardServer();
      const item = yield* createItem({ title: "Harbor" });
      const owner = item.doc.created ?? "";
      yield* ws.writeText(`${item.dir}/references/brief.txt`, "keep");
      yield* replaceOwner(item.dir);
      const folder = itemReferences(item);
      const before = yield* listReferences(folder);
      const { path, size, mtime } = before[0]!;
      const url = `/api/item/${route}?id=${item.id}`;
      const body = new FormData();
      body.set("owner", owner);
      body.set(route === "media" ? "file" : "files", new File(["new"], "logo.png"));

      if (route === "references/link")
        yield* (yield* FakeAgentDir).bin("yt-dlp", `printf 'clip' > source.mp4\necho "Clip"\n`);

      const response = yield* Match.value(route).pipe(
        Match.when("references/remove", () =>
          server.sendJson("POST", url, { path, expect: { size, mtime }, ifMatch: { owner } }),
        ),
        Match.when("references/link", () =>
          server.sendJson("POST", url, { url: "https://youtu.be/abc", ifMatch: { owner } }),
        ),
        Match.orElse(() => server.send(url, { method: "POST", body })),
      );

      yield* refused(response);
      expect((yield* getItem(item.id)).media).toEqual([]);
      expect(yield* listReferences(folder)).toEqual(before);
      expect(yield* ws.exists(`${item.dir}/.downloads`)).toBe(false);
    }),
  );
}

// Regression: a video replaced while the upload was being copied kept the copy as its own media,
// and a dropped folder left its folders behind on the replacement.
for (const route of ["media", "references"]) {
  it.live(`${route} copied until after another video took the id leaves nothing behind`, () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const item = yield* createItem({ title: "Harbor" });
      const replaced = yield* Ref.make(false);

      const server = yield* boardServer().pipe(
        Effect.provideService(Workspace, {
          ...ws,
          importFile: (from, to) =>
            Effect.andThen(
              ws.importFile(from, to),
              Effect.gen(function* () {
                if (!(yield* Ref.getAndSet(replaced, true)))
                  yield* ws.writeText(`${item.dir}/item.yaml`, replacedDoc);
              }),
            ),
        }),
      );

      const body = new FormData();
      body.set("owner", item.doc.created ?? "");
      body.set(route === "media" ? "file" : "files", new File(["frames"], "clip.mp4"));

      if (route === "references") body.set("paths", "folder/nested/clip.mp4");

      yield* refused(
        yield* server.send(`/api/item/${route}?id=${item.id}`, { method: "POST", body }),
      );

      const dir = yield* ws.abs(item.dir);
      // Staged copies are dotfiles, which the workspace listing leaves out.
      const left = yield* Effect.promise(() => readdir(dir, { recursive: true }));

      expect(yield* Ref.get(replaced)).toBe(true);
      expect((yield* getItem(item.id)).media).toEqual([]);
      expect(yield* listReferences(itemReferences(item))).toEqual([]);
      expect(left.filter((name) => name !== "item.yaml" && name !== "references")).toEqual([]);
    }),
  );
}

// Regression: preparing a revision reads the film's media, and a video replaced while that ran
// kept the edit of the video before it in its own composition and history.
it.live("an edit prepared until after another video took the id writes nothing of it", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* createItem({ title: "Harbor" });
    const src = "references/sound.wav";
    yield* ws.writeText(`${item.dir}/${src}`, "sound");
    const film = { ...smallFilm("before"), music: { src } };
    const revision = yield* saveFilm(item, film, undefined);
    const before = yield* liveComposition(item);
    const history = yield* loadHistory(item);
    const replaced = yield* Ref.make(false);

    const server = yield* boardServer().pipe(
      Effect.provideService(Workspace, {
        ...ws,
        identity: (file) =>
          Effect.tap(ws.identity(file), () =>
            Effect.gen(function* () {
              if (file === `${item.dir}/${src}` && !(yield* Ref.getAndSet(replaced, true)))
                yield* ws.writeText(`${item.dir}/item.yaml`, replacedDoc);
            }),
          ),
      }),
    );

    const response = yield* server.sendJson("POST", `/api/item/composition?id=${item.id}`, {
      revision,
      film: { ...smallFilm("after"), music: { src } },
      ifMatch: { owner: item.doc.created ?? "" },
    });

    yield* refused(response);
    expect(yield* Ref.get(replaced)).toBe(true);
    expect(yield* liveComposition(item)).toEqual(before);
    expect(yield* loadHistory(item)).toEqual(history);
  }),
);

it.live("a stale details change answers 409 with the part that changed and its revision", () =>
  Effect.gen(function* () {
    const server = yield* boardServer();
    const item = yield* createItem({ title: "Harbor" });
    const changed = yield* updateDetails(item.id, { title: "Harbor at dawn" });

    const response = yield* server.sendJson("PATCH", `/api/item?id=${item.id}`, {
      title: "Mine",
      ifMatch: { owner: item.doc.created ?? "", item: item.revision },
    });

    expect(response.status).toBe(409);
    expect(yield* decodedOf(Stale, response)).toEqual({
      error: "This video's details changed since they were read. Read them again and retry.",
      stale: { part: "item", current: changed.revision },
    });
  }),
);

it.live("a stale kept change returns 409 and can be retried with the current revision", () =>
  Effect.gen(function* () {
    const server = yield* boardServer();
    const item = yield* createItem({ title: "Harbor" });
    const source = yield* createItem({ title: "Source" });

    const add = (kept: string) =>
      server.sendJson("POST", `/api/item/kept?id=${item.id}`, {
        add: { kind: "item", item: { id: source.id } },
        ifMatch: { owner: item.doc.created ?? "", kept },
      });

    const response = yield* add("outdated");
    expect(response.status).toBe(409);
    const { stale } = yield* decodedOf(Stale, response);
    expect(stale).toEqual({ part: "kept", current: "none" });
    const saved = yield* add(stale.current);
    expect(saved.status).toBe(200);
    expect(
      (yield* decodedOf(Schema.Struct({ revisions: Revisions }), saved)).revisions.kept,
    ).not.toBe(stale.current);
  }),
);

it.live("an item's revisions are the tokens of the files it was read from", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const server = yield* boardServer();
    const item = yield* createItem({ title: "Harbor" });
    const source = yield* createItem({ title: "Source" });
    const note = { id: "n1", kind: "note" as const, x: 0, y: 0, text: "Keep" };
    yield* changePlanning(item.id, { kind: "canvas", ops: [{ op: "add", item: note }] });
    yield* updateDetails(item.id, { hook: "Wait for it" });
    yield* changeKept(item.id, { add: { kind: "item", item: { id: source.id } } });

    const detail = yield* server.send(`/api/item?id=${item.id}`);
    const { revisions } = yield* decodedOf(Schema.Struct({ revisions: Revisions }), detail);
    const summaries = yield* server.send("/api/items");

    const listed = yield* decodedOf(
      Schema.Array(Schema.Struct({ id: Schema.String, revision: Schema.String })),
      summaries,
    );

    const files = ["item.yaml", "planning.json", "history/history.yaml", "pointers.json"];

    const [itemText, planning, history, kept] = yield* Effect.forEach(files, (name) =>
      ws.readText(`${item.dir}/${name}`),
    );

    expect(revisions).toEqual({
      item: sha256(itemText!),
      planning: sha256(planning!),
      history: sha256(history!),
      kept: sha256(kept!),
    });
    expect(listed.find((summary) => summary.id === item.id)?.revision).toBe(sha256(itemText!));
  }),
);
