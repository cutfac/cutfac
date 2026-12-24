import { expect, test } from "bun:test";

import { Effect, Layer, Schema } from "effect";

import { defineVideo } from "../src/core/composition.ts";
import { GPU_RENDERER_UNAVAILABLE } from "../src/core/gpuFrameExporter.ts";
import { createItem } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { testEffect } from "./effect.ts";
import { mcpServer, upToDateAgents } from "./mcpClient.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("mcp gpu"), fakeAgents));

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const Saved = Schema.Struct({
  composition: Schema.Struct({ revision: Schema.String }),
  next: Schema.String,
});

const Moved = Schema.Struct({
  updated: Schema.Struct({ revision: Schema.String }),
  next: Schema.String,
});

const Rendered = Schema.Struct({
  status: Schema.String,
  log: Schema.Array(Schema.String),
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

live(
  "GPU films steer compose and failed renders to Cutfac Desktop instead of headless MCP rendering",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      yield* upToDateAgents;
      const server = yield* mcpServer(ws.root);
      const item = yield* createItem({ title: "GPU film" });

      const saved = yield* server.call("compose", { id: item.id, film }, Saved);

      expect(saved.next).toContain("Cutfac Desktop");
      expect(saved.next).toContain("finish this run first");
      expect(saved.next).toContain("verify/review");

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

      expect(moved.next).toContain("Cutfac Desktop");
      expect(moved.next).toContain("finish this run first");

      const failed = yield* server.call(
        "render",
        { id: item.id, composition: moved.updated.revision },
        Rendered,
      );

      expect(failed.status).toBe("failed");
      expect(failed.log).toContain(GPU_RENDERER_UNAVAILABLE);
      expect(failed.next).toContain("Cutfac Desktop");
      expect(failed.next).toContain("finish this run first");
      expect(failed.next).toContain("verify/review");
      expect(failed.next).not.toContain("call compose");
      expect(failed.next).not.toContain("call render again");
    }),
  30_000,
);
