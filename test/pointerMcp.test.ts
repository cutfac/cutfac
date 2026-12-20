import { expect } from "bun:test";

import { Effect, Layer, Schema } from "effect";

import { Workspace } from "../src/core/workspace.ts";
import { plan, scene, video } from "./cutFixtures.ts";
import { testEffect } from "./effect.ts";
import { mcpServer } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace(), fakeAgents));

const at = "2026-01-01T00:00:00Z";

const message = { id: "open", at, body: "Compare the cut" };

const attached = { kind: "item", item: { id: "source", created: at } };

const pointerDetails = Schema.optionalKey(Schema.Array(Schema.Unknown));

const withTitle = (title: string) => ({
  pointers: [attached],
  pointerObservations: [{ id: "source", title }],
});

it.live(
  "get_item distinguishes reused identities, includes follow-ups and refreshes on each call",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const dir = yield* ws.abs("items/source");
      yield* ws.writeText(
        "items/source/item.yaml",
        JSON.stringify({ title: "Harbor", status: "done", created: at }),
      );
      yield* ws.writeText(
        "items/source/composition.json",
        JSON.stringify(video([scene("dock"), scene("boat", 45)])),
      );
      yield* ws.writeText("items/source/Output.mp4", "master");
      yield* ws.writeText(
        "items/source/planning.json",
        JSON.stringify({
          version: 1,
          created: at,
          current: "saved",
          versions: [
            {
              id: "saved",
              feedbackId: "sketch",
              index: 0,
              at,
              value: { kind: "board", plan: { ...plan("dock", "boat"), title: "Departure" } },
            },
          ],
          drafts: [],
        }),
      );
      yield* ws.writeText(
        "items/owner/item.yaml",
        JSON.stringify({
          title: "Owner",
          feedback: [
            {
              ...message,
              status: "resolved",
              pointers: [attached],
              followUps: [
                {
                  ...message,
                  id: "follow",
                  pointers: [{ kind: "item", item: { id: "source", created: "earlier" } }],
                  pointerObservations: [{ id: "source", title: "Old harbor" }],
                },
              ],
            },
          ],
        }),
      );
      const server = yield* mcpServer(ws.root);

      const get = (id: string) =>
        server.call("get_item", { id }, Schema.Struct({ pointerDetails }));

      const detail = yield* get("owner");

      expect(detail.pointerDetails).toEqual([
        {
          messageId: "open",
          pointers: [
            {
              state: "available",
              id: "source",
              title: "Harbor",
              status: "done",
              absDir: dir,
              composition: {
                path: `${dir}/composition.json`,
                scenes: 2,
                seconds: 2.5,
                width: 160,
                height: 90,
                output: "Output.mp4",
              },
              plan: {
                version: "saved",
                kind: "board",
                title: "Departure",
                shots: 2,
                path: `${dir}/planning.json`,
              },
              media: {
                path: `${dir}/Output.mp4`,
                kind: "video",
                note: "may be older than the composition",
              },
              read: ['compose({id:"source"})', 'get_item({id:"source"})'],
            },
          ],
        },
        {
          messageId: "follow",
          pointers: [{ state: "replaced", id: "source", title: "Old harbor" }],
        },
      ]);
      expect(yield* get("source")).not.toHaveProperty("pointerDetails");
      yield* ws.remove("items/source");
      expect((yield* get("owner")).pointerDetails).toMatchObject([
        { messageId: "open", pointers: [{ state: "missing", id: "source" }] },
        { messageId: "follow", pointers: [{ state: "missing", title: "Old harbor" }] },
      ]);
    }),
  20_000,
);

it.live(
  "list_open_feedback keeps evidence with its own canvas or ordinary message, even for the same missing id",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const idea = { title: "Blue hour", hook: "Pier", premise: "Sail", why: "Glow", seconds: 4 };
      yield* ws.writeText(
        "items/early/item.yaml",
        JSON.stringify({
          title: "Pitch",
          feedback: [
            {
              ...message,
              id: "pitch",
              status: "resolved",
              creative: { kind: "ideas" },
              resolution: JSON.stringify({ ideas: [idea] }),
            },
            { ...message, id: "takes", variants: { wanted: 2 } },
          ],
        }),
      );
      yield* ws.writeText("items/early/composition.json", JSON.stringify(video([scene("draft")])));
      yield* ws.writeText(
        "items/owner/item.yaml",
        JSON.stringify({
          title: "Owner",
          feedback: [
            {
              ...message,
              ...withTitle("Original"),
              followUps: [{ ...message, id: "follow", ...withTitle("Retitled") }],
            },
            {
              ...message,
              id: "canvas",
              canvas: { selected: [], revision: 0 },
              ...withTitle("Last name"),
              pointers: [attached, { kind: "item", item: { id: "early" } }],
            },
            { ...message, id: "unrelated" },
          ],
        }),
      );
      const server = yield* mcpServer(ws.root);

      const listed = yield* server.call(
        "list_open_feedback",
        {},
        Schema.Struct({
          feedback: Schema.Array(
            Schema.Struct({
              feedback: Schema.Struct({ id: Schema.String }),
              canvas: Schema.optionalKey(Schema.Struct({ whole: Schema.Boolean })),
              pointerDetails,
            }),
          ),
        }),
      );

      const entry = (id: string) => listed.feedback.find((row) => row.feedback.id === id);
      expect(entry("open")?.pointerDetails).toEqual([
        { messageId: "open", pointers: [{ state: "missing", id: "source", title: "Original" }] },
        { messageId: "follow", pointers: [{ state: "missing", id: "source", title: "Retitled" }] },
      ]);
      expect(entry("canvas")?.canvas?.whole).toBe(true);
      expect(entry("canvas")?.pointerDetails).toEqual([
        {
          messageId: "canvas",
          pointers: [
            { state: "missing", id: "source", title: "Last name" },
            {
              state: "available",
              id: "early",
              title: "Pitch",
              status: "drafting",
              absDir: yield* ws.abs("items/early"),
              busy: "variants",
              plan: { version: "pitch/0/result", kind: "ideas", title: "Blue hour" },
              read: ['get_item({id:"early"})'],
            },
          ],
        },
      ]);
      expect(entry("unrelated")).not.toHaveProperty("pointerDetails");
    }),
  20_000,
);
