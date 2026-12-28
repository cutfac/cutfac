import { describe, expect } from "bun:test";

import { Context, Effect, FileSystem, Layer, Schema } from "effect";

import { buildEditPrompt } from "../src/core/editPrompt.ts";
import { requestEdit } from "../src/core/edits.ts";
import { updateDetails } from "../src/core/history.ts";
import { readHistory } from "../src/core/historyStore.ts";
import { createItem, getItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { AppToolkit } from "../src/mcp/app.ts";
import { CutfacToolkit } from "../src/mcp/server.ts";
import { testEffect } from "./effect.ts";
import { mcpServer, Overview, upToDateAgents } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("mcp"), fakeAgents));

const ToolList = Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) });

const Created = Schema.Struct({ id: Schema.String });

const Updated = Schema.Struct({ status: Schema.String });

const Revisions = Schema.Struct({
  revisions: Schema.Struct({ item: Schema.String, film: Schema.optionalKey(Schema.String) }),
});

const FreeVersion = Schema.Struct({ freeVersion: Schema.optional(Schema.String) });

const FormatDetail = Schema.Struct({
  id: Schema.String,
  readme: Schema.optional(Schema.String),
});

const FormatCheck = Schema.Struct({
  ready: Schema.Boolean,
  problems: Schema.Array(Schema.Struct({ kind: Schema.String, subject: Schema.String })),
});

const ItemInputs = Schema.Struct({
  doc: Schema.Struct({ inputs: Schema.optional(Schema.Record(Schema.String, Schema.String)) }),
});

const ToolEntry = Schema.Struct({
  name: Schema.String,
  inputSchema: Schema.Struct({ type: Schema.String }),
  outputSchema: Schema.optionalKey(Schema.Json),
});

const RawTools = Schema.Struct({ tools: Schema.Array(ToolEntry) });

const RawToolResult = Schema.Struct({
  structuredContent: Schema.optionalKey(Schema.Json),
  content: Schema.Array(
    Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
  ),
});

const verifyToolResult = (result: typeof RawToolResult.Type) => {
  const structured = result.structuredContent;

  expect(structured).toBeDefined();
  expect(Schema.is(Schema.JsonObject)(structured)).toBe(true);
  expect(result.content[0]?.type).toBe("text");
  expect(JSON.parse(result.content[0]?.text ?? "null")).toEqual(structured);
};

describe("the MCP server's tools", () => {
  it.live(
    "lists the workspace tools",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;

        yield* upToDateAgents;
        const server = yield* mcpServer(ws.root);

        const { tools } = yield* server.request("tools/list", {}, ToolList);
        const names = tools.map((tool) => tool.name);

        expect(names).toContain("create_item");
        expect(names).toContain("update_item");
        expect(names).not.toContain("set_schedule");
        expect(names).toContain("workspace_overview");
        expect(names).toContain("check_format");
        expect(names).toContain("get_skill");
        expect(names).toContain("review_media");
        expect(names).toContain("send_feedback_to_cutfac");
        expect(names).toContain("update_brief");
        expect(names).toContain("render");
      }),
    20_000,
  );

  it.live(
    "every tool has an object input schema, no output schema, and a small listing",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;

        yield* upToDateAgents;
        const server = yield* mcpServer(ws.root);
        const raw = yield* server.request("tools/list", {}, Schema.Json);
        const { tools } = yield* Schema.decodeUnknownEffect(RawTools)(raw);
        const expected = [...Object.keys(CutfacToolkit.tools), ...Object.keys(AppToolkit.tools)];

        expect(tools.map((entry) => entry.name).toSorted()).toEqual(expected.toSorted());
        expect(Buffer.byteLength(JSON.stringify(raw))).toBeLessThan(150_000);

        for (const entry of tools) {
          expect({ name: entry.name, type: entry.inputSchema.type }).toEqual({
            name: entry.name,
            type: "object",
          });
          expect(Object.hasOwn(entry, "outputSchema")).toBe(false);
        }
      }),
    20_000,
  );

  it.live(
    "tool results carry both structured content and the same JSON text",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;

        yield* upToDateAgents;
        const server = yield* mcpServer(ws.root);

        const call = (name: string, args: Schema.JsonObject) =>
          server.request("tools/call", { name, arguments: args }, RawToolResult);

        const created = yield* call("create_item", { title: "Raw result" });

        verifyToolResult(created);

        const { id } = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(
          created.structuredContent,
        );

        verifyToolResult(yield* call("get_item", { id }));
        verifyToolResult(yield* call("workspace_overview", {}));
      }),
    20_000,
  );

  it.live(
    "compose and update_planning reject invalid payloads while decoding parameters",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;

        yield* upToDateAgents;
        const server = yield* mcpServer(ws.root);

        const film = {
          version: 1,
          output: "Invalid.mp4",
          width: 144,
          height: 256,
          fps: { num: 30, den: 1 },
          scenes: [
            {
              id: "s1",
              frames: 30,
              background: "#000000",
              layers: [{ kind: "bogus" }],
            },
          ],
        };

        const compose = yield* Effect.flip(
          server.call("compose", { id: "missing", film }, Schema.Json),
        );

        expect(compose.message).toContain("Invalid parameters for tool 'compose'");

        for (const kind of ["text", "box", "image", "scene3d"])
          expect(compose.message).toContain(kind);

        const planning = yield* Effect.flip(
          server.call(
            "update_planning",
            {
              id: "missing",
              change: {
                kind: "canvas",
                ops: [{ op: "add", item: { kind: "sticky", id: "n", x: 1, y: 2 } }],
              },
            },
            Schema.Json,
          ),
        );

        expect(planning.message).toContain("Invalid parameters for tool 'update_planning'");

        for (const kind of [
          "note",
          "cut",
          "reference",
          "row",
          "rect",
          "ellipse",
          "text",
          "arrow",
          "line",
        ])
          expect(planning.message).toContain(kind);
        expect(planning.message).not.toContain('"rect" | "ellipse"');

        const missingField = yield* Effect.flip(
          server.call(
            "update_planning",
            {
              id: "missing",
              change: {
                kind: "canvas",
                ops: [{ op: "add", item: { kind: "note", id: "n", x: 1, y: 2 } }],
              },
            },
            Schema.Json,
          ),
        );

        expect(missingField.message).toContain("Invalid parameters for tool 'update_planning'");
        expect(missingField.message).toContain('["change"]["ops"][0]["item"]["text"]');
      }),
    20_000,
  );

  it.live(
    "agents can create an item and hand it over for review",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;

        yield* upToDateAgents;
        const server = yield* mcpServer(ws.root);

        const created = yield* server.call(
          "create_item",
          { title: "First post", format: "demo" },
          Created,
        );

        expect(created.id).toBe("demo/first-post");

        const { revisions } = yield* server.call("get_item", { id: created.id }, Revisions);
        expect(revisions.film).toBe("none");

        const updated = yield* server.call(
          "update_item",
          { id: created.id, revision: revisions.item, status: "review", hook: "One move wins" },
          Updated,
        );

        expect(updated.status).toBe("review");

        const overview = yield* server.call("workspace_overview", {}, Overview);

        expect(overview.items).toEqual({ review: 1 });
      }),
    20_000,
  );

  it.live(
    "an agent's item update without the revision it read, or with an older one, saves nothing",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;

        yield* upToDateAgents;
        const server = yield* mcpServer(ws.root);
        const item = yield* createItem({ title: "Harbor" });
        const { revisions } = yield* server.call("get_item", { id: item.id }, Revisions);
        yield* updateDetails(item.id, { notes: "The user's words" });
        const text = yield* ws.readText(`${item.dir}/item.yaml`);

        const unread = yield* Effect.forEach([{}, { revision: "" }, { revision: "  " }], (base) =>
          Effect.flip(server.call("update_item", { id: item.id, notes: "Mine", ...base }, Updated)),
        );

        const stale = yield* Effect.flip(
          server.call(
            "update_item",
            { id: item.id, revision: revisions.item, notes: "Mine" },
            Updated,
          ),
        );

        for (const error of unread)
          expect(error.message).toBe(
            "Pass the item's revision: call get_item and send its revisions.item as revision, then retry.",
          );
        expect(stale.message).toBe(
          "This video's details changed since they were read. Read them again and retry.",
        );
        expect(yield* ws.readText(`${item.dir}/item.yaml`)).toBe(text);
      }),
    20_000,
  );

  it.live(
    "a video downloaded from chat is a reference and leaves the current cut and history intact",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;
        const fakes = yield* upToDateAgents;
        yield* fakes.bin("yt-dlp", 'printf "source" > source.mp4\necho "Clip"\n');
        const server = yield* mcpServer(ws.root);
        const { id, dir } = yield* createItem({ title: "Clip" });
        const media = "clip.mp4";
        yield* ws.writeText(`${dir}/${media}`, "current cut");

        const { item, feedback } = yield* requestEdit(id, { media, body: "Download the original" });
        const history = yield* readHistory(item);

        expect(yield* buildEditPrompt(item, feedback)).toContain("add_video_reference");

        const { path } = yield* server.call(
          "add_video_reference",
          { id, url: "https://youtu.be/abc" },
          Schema.Struct({ path: Schema.String }),
        );

        yield* server.call(
          "resolve_feedback",
          { item: id, feedbackId: feedback.id, resolution: "Saved the reference" },
          Schema.Struct({ ok: Schema.Boolean }),
        );

        const current = yield* getItem(id);

        expect(path).toBe("references/clip.mp4");
        expect(yield* ws.readText(`${dir}/${path}`)).toBe("source");
        expect(yield* ws.readText(`${dir}/${media}`)).toBe("current cut");
        expect(current.media).toEqual(item.media);
        expect(current.doc.feedback[0]?.context?.after).toBeUndefined();
        expect(yield* readHistory(item)).toEqual(history);
      }),
    20_000,
  );

  it.live(
    "a tool error comes back as an error result, not a crash",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;

        yield* upToDateAgents;
        const server = yield* mcpServer(ws.root);

        const error = yield* Effect.flip(server.call("get_item", { id: "missing/item" }, Created));

        expect(error.message).toContain("missing/item");
        expect(yield* server.call("workspace_overview", {}, Overview)).toBeDefined();
      }),
    20_000,
  );

  it.live(
    "the Cutfac app's free version tells agents what is left, then refuses a new video, one written by hand too",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const ws = yield* Workspace;

        yield* upToDateAgents;
        const server = yield* mcpServer(ws.root);

        const free = Context.get(yield* Layer.build(tempWorkspace("free")), Workspace);
        const data = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-app-data-" });
        const app = yield* mcpServer(free.root, { env: { CUTFAC_DESKTOP_DATA: data } });

        expect(
          (yield* server.call("workspace_overview", {}, FreeVersion)).freeVersion,
        ).toBeUndefined();
        expect((yield* app.call("workspace_overview", {}, FreeVersion)).freeVersion).toBe(
          "Cutfac free version: 0 of 3 videos used on this Mac.",
        );

        yield* app.call("create_item", { title: "One" }, Created);
        yield* app.call("create_item", { title: "Two" }, Created);

        const last = yield* app.call(
          "create_item",
          { title: "Three" },
          Schema.Struct({ ...Created.fields, ...FreeVersion.fields }),
        );

        expect(last.freeVersion).toContain("3 of 3 videos used");
        expect(last.freeVersion).toContain("https://cutfac.com/pricing");

        const refused = yield* Effect.flip(app.call("create_item", { title: "Four" }, Created));

        expect(refused.message).toContain("License Key");

        const { revisions } = yield* app.call("get_item", { id: last.id }, Revisions);

        expect(
          yield* app.call(
            "update_item",
            { id: last.id, revision: revisions.item, status: "review" },
            Updated,
          ),
        ).toEqual({ status: "review" });

        const items = free.config.paths.items;

        yield* free.writeText(
          `${items}/handmade/item.yaml`,
          yield* free.readText(`${items}/${last.id}/item.yaml`),
        );

        const handmade = yield* Effect.flip(
          app.call(
            "update_item",
            { id: "handmade", revision: "unread", status: "review" },
            Updated,
          ),
        );

        expect(handmade.message).toContain("wasn't made by create_item");
      }),
    60_000,
  );

  it.live(
    "agents can check a template and fill its inputs",
    () =>
      Effect.gen(function* () {
        const ws = yield* Workspace;

        yield* upToDateAgents;
        const server = yield* mcpServer(ws.root);

        yield* server.call(
          "save_format",
          {
            id: "art",
            title: "Art motion",
            skills: [{ name: "art-motion" }],
            inputs: [
              {
                id: "style",
                title: "Style",
                choices: [
                  { id: "swiss", title: "Swiss" },
                  { id: "neon", title: "Neon" },
                ],
                default: "swiss",
              },
            ],
          },
          Created,
        );

        const format = yield* server.call("get_format", { id: "art" }, FormatDetail);

        expect(format.id).toBe("art");
        expect(format.readme).toBeUndefined();

        const check = yield* server.call("check_format", { id: "art" }, FormatCheck);

        expect(check.ready).toBe(false);
        expect(check.problems).toEqual([{ kind: "skill", subject: "art-motion" }]);

        const created = yield* server.call(
          "create_item",
          { title: "Morning routine", format: "art", inputs: { style: "neon" } },
          Created,
        );

        const item = yield* server.call("get_item", { id: created.id }, ItemInputs);

        expect(item.doc.inputs).toEqual({ style: "neon" });
      }),
    20_000,
  );
});
