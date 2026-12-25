import { expect } from "bun:test";

import { Effect, Layer, Option, Schema } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { createItem } from "../src/core/items.ts";
import { readRender } from "../src/core/render.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { mcpServer, upToDateAgents } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("mcp gpu"), fakeAgents));

const Saved = Schema.Struct({
  composition: Schema.Struct({ revision: Schema.String }),
  desktopRender: Schema.Boolean,
  next: Schema.String,
});

const Moved = Schema.Struct({
  updated: Schema.Struct({ revision: Schema.String }),
  desktopRender: Schema.Boolean,
  next: Schema.String,
});

const film = defineVideo({
  version: 1,
  output: "GpuFilm.mp4",
  width: 160,
  height: 90,
  fps: { num: 30, den: 1 },
  scenes: [
    {
      id: "shot",
      frames: 4,
      background: "#111111",
      layers: [
        {
          kind: "box",
          id: "card",
          x: 80,
          y: 45,
          width: 40,
          height: 20,
          color: "#ff0000",
          rotation: 30,
        },
      ],
    },
  ],
});

it.live(
  "standalone MCP keeps GPU editing live, requires publication consent and never starts a headless export",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      yield* upToDateAgents;
      const server = yield* mcpServer(ws.root);
      const item = yield* createItem({ title: "GPU film" });

      const saved = yield* server.call("compose", { id: item.id, film }, Saved);

      expect(saved.desktopRender).toBe(false);
      expect(saved.next).toContain("Open this workspace in Cutfac Desktop");

      const moved = yield* server.call(
        "compose",
        {
          id: item.id,
          revision: saved.composition.revision,
          command: {
            kind: "move",
            sceneId: "shot",
            layerId: "card",
            dx: 5,
            dy: 0,
            range: { from: 0, until: 4 },
          },
        },
        Moved,
      );

      expect(moved.desktopRender).toBe(false);
      expect(moved.next).toContain("updated.revision");
      expect(moved.updated.revision).not.toBe(saved.composition.revision);

      const render = (params: Schema.JsonObject) =>
        Effect.flip(server.call("render", { id: item.id, ...params }, Schema.Json));

      const composition = moved.updated.revision;
      const range = { from: 1, until: 2 };

      expect((yield* render({ composition })).message).toMatch(/publish:\s*true/);
      expect((yield* render({ composition, range, publish: true })).message).toMatch(
        /publish.*range/i,
      );
      expect((yield* render({ publish: true })).message).toContain("composition");

      for (const params of [
        { composition, range },
        { composition, publish: true },
      ]) {
        const error = yield* render(params);
        expect(error.message).toContain("Open this workspace in Cutfac Desktop");
      }

      expect(Option.isNone(yield* readRender(item.id))).toBe(true);
      expect(yield* ws.exists(`${item.dir}/${film.output}`)).toBe(false);
    }),
  15_000,
);
