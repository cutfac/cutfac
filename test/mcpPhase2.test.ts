import { expect } from "bun:test";
import { join } from "node:path";

import { Effect, FileSystem, Layer, Schema } from "effect";

import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { mcpServer, type McpServer } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("editing"), fakeAgents));

const refused = Effect.fnUntraced(function* (
  server: McpServer,
  name: string,
  args: Schema.JsonObject,
  reason: RegExp,
) {
  const error = yield* Effect.flip(server.call(name, args, Schema.Json));
  expect(error.message).toMatch(reason);
});

it.live(
  "external stdio advertises the Phase 2 editing and workspace tools",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const server = yield* mcpServer(ws.root);

      const { tools } = yield* server.request(
        "tools/list",
        {},
        Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
      );

      expect(tools.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          "pick_variant",
          "preview_variant_merge",
          "merge_variant",
          "restore_edit",
          "get_planning",
          "update_planning",
          "create_film_row",
          "undo_item",
          "redo_item",
          "import_local_media",
          "list_workspaces",
          "switch_workspace",
        ]),
      );
    }),
  20_000,
);

it.live(
  "stdio imports local files into the requested item and rejects traversal and symlinks",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const source = join(dir, "frame.png");
      const text = join(dir, "notes.txt");
      const link = join(dir, "link.png");

      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      );

      yield* fs.writeFile(source, png);
      yield* fs.writeFileString(text, "Keep the wide shot");
      yield* fs.symlink(source, link);

      const { id, dir: item } = yield* createItem({ title: "Imports" });
      const server = yield* mcpServer(ws.root);
      const imported = Schema.Struct({ path: Schema.String });
      const media = yield* server.call("import_local_media", { id, source }, imported);
      expect(media.path).toMatch(/^(?:\[1x1\] )?frame\.png$/);
      expect(Buffer.from(yield* fs.readFile(yield* ws.abs(`${item}/${media.path}`)))).toEqual(png);

      const ref = yield* server.call(
        "import_local_media",
        { id, source: text, target: "references" },
        imported,
      );

      expect(ref.path).toBe("references/notes.txt");
      expect(yield* ws.readText(`${item}/${ref.path}`)).toBe("Keep the wide shot");
      yield* refused(
        server,
        "import_local_media",
        { id, source, name: "../escape.png" },
        /traversal/i,
      );
      yield* refused(server, "import_local_media", { id, source: link }, /symlink/i);
    }),
  20_000,
);

const Book = Schema.Struct({
  owner: Schema.String,
  revision: Schema.String,
  planning: Schema.Struct({
    versions: Schema.Array(Schema.Struct({ id: Schema.String, value: Schema.Json })),
    drafts: Schema.Array(Schema.Struct({ token: Schema.String })),
    canvas: Schema.optionalKey(Schema.Struct({ items: Schema.Array(Schema.Json) })),
  }),
});

it.live(
  "stdio checkpoints a draft and forks a new storyboard row without accepting stale edits",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { id } = yield* createItem({ title: "Storyboard" });
      const { feedback } = yield* requestEdit(id, { body: "Plan", creative: { kind: "board" } });

      const plan = {
        title: "Station",
        why: "Arrival",
        shots: [{ seconds: 2, visual: "Platform", sketch: "", line: "Go", purpose: "Opening" }],
      };

      yield* resolveEdit(id, feedback.id, "Ready", undefined, { concepts: [plan] });
      const server = yield* mcpServer(ws.root);
      const initial = yield* server.call("get_planning", { id }, Book);
      const base = initial.planning.versions[0]!.id;

      const args = (book: typeof Book.Type, change: Schema.JsonObject) => ({
        id,
        change,
        ifMatch: { owner: book.owner, planning: book.revision },
      });

      const draft = yield* server.call(
        "update_planning",
        args(initial, {
          kind: "draft",
          base,
          expected: null,
          value: { kind: "board", plan: { ...plan, title: "Departure" } },
        }),
        Book,
      );

      const checkpoint = { kind: "checkpoint", base, expected: draft.planning.drafts[0]!.token };
      yield* refused(server, "update_planning", args(initial, checkpoint), /plan changed/i);
      const saved = yield* server.call("update_planning", args(draft, checkpoint), Book);
      const version = saved.planning.versions.at(-1)!;
      expect(version.value).toMatchObject({ plan: { title: "Departure" } });
      const row = { id: "alternative", x: 0, y: 600 };

      const fork = yield* server.call(
        "update_planning",
        args(saved, {
          kind: "fork",
          base: version.id,
          value: version.value,
          row,
        }),
        Book,
      );

      const copy = fork.planning.versions.at(-1)!;
      expect(copy.id).not.toBe(version.id);
      const read = yield* server.call("get_planning", { id }, Book);
      expect(read.planning.canvas?.items).toContainEqual(
        expect.objectContaining({ ...row, version: copy.id }),
      );
    }),
  20_000,
);

it.live(
  "stdio undo and redo restore item details and report both history boundaries",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { id } = yield* createItem({ title: "History" });
      const server = yield* mcpServer(ws.root);

      const read = () =>
        server.call(
          "get_item",
          { id },
          Schema.Struct({
            doc: Schema.Struct({ notes: Schema.optionalKey(Schema.String) }),
            revisions: Schema.Struct({ item: Schema.String }),
          }),
        );

      const original = yield* read();
      yield* server.call(
        "update_item",
        { id, revision: original.revisions.item, notes: "Edited" },
        Schema.Json,
      );
      yield* server.call("undo_item", { id }, Schema.Json);
      expect((yield* read()).doc.notes).toBe(original.doc.notes);
      yield* refused(server, "undo_item", { id }, /nothing to undo/i);
      yield* server.call("redo_item", { id }, Schema.Json);
      expect((yield* read()).doc.notes).toBe("Edited");
      yield* refused(server, "redo_item", { id }, /nothing to redo/i);
    }),
  20_000,
);

it.live(
  "stdio identifies the missing request or take in variant errors",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { id: item } = yield* createItem({ title: "Variants" });
      const { feedback } = yield* requestEdit(item, { body: "Compare" });
      const server = yield* mcpServer(ws.root);
      const take = { item, feedbackId: feedback.id, variantId: "missing" };
      yield* refused(server, "pick_variant", take, /no versions? /i);
      yield* refused(server, "preview_variant_merge", take, /no version missing/i);
      yield* refused(
        server,
        "restore_edit",
        { item, feedbackId: "unknown" },
        /feedback unknown not found/i,
      );
    }),
  20_000,
);
