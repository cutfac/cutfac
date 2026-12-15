import { expect, test } from "bun:test";

import { Effect, Layer, Option, Schema } from "effect";

import { createItem, getItem, listItemIds } from "../src/core/items.ts";
import { probe } from "../src/core/media.ts";
import { makeRenders, readRender, requestStop } from "../src/core/render.ts";
import { SceneTrack } from "../src/core/sceneSchema.ts";
import { Workspace } from "../src/core/workspace.ts";
import { eventually, testEffect } from "./effect.ts";
import { boardServer, decodedOf, type BoardServer } from "./routeSupport.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Scenes"), fakeAgents));

const live: typeof it.live =
  Bun.which("ffmpeg") && Bun.which("ffprobe") ? it.live : (name) => test.skip(name, () => {});

const scenes = [
  { title: "Opening", duration: 2 },
  { title: "Ending", duration: 1 },
];

const render = [
  "color=red",
  'if [ "$CUTFAC_SCENE_INDEX" = "2" ]; then color=blue; touch second; while [ ! -f release ]; do sleep .02; done; fi',
  'ffmpeg -loglevel error -f lavfi -i "color=c=$color:s=180x320:r=30" -f lavfi -i sine=frequency=440 -t "$CUTFAC_SCENE_DURATION" -c:v libx264 -pix_fmt yuv420p -c:a aac "$CUTFAC_SCENE_OUTPUT"',
].join("; ");

const singleProcess = `set -e
draw() { ${render}; echo "CutfacScene $CUTFAC_SCENE_INDEX"; }
draw
echo "CutfacPreview /9j/Af/Z"
echo "Rendered 1/30"
CUTFAC_SCENE_OUTPUT=$(bun -e 'console.log(JSON.parse(process.env.CUTFAC_SCENES)[1].output)')
CUTFAC_SCENE_INDEX=2
CUTFAC_SCENE_DURATION=1
draw`;

const board = Schema.Struct({ sequence: SceneTrack });

const gallery = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    running: Schema.Boolean,
    approvals: Schema.Finite,
  }),
);

const trackOf = (server: BoardServer, id: string) =>
  Effect.gen(function* () {
    const response = yield* server.send("/api/item?id=" + encodeURIComponent(id));

    return (yield* decodedOf(board, response)).sequence;
  });

live(
  "an agent can start on a finished scene during rendering and its question reaches the full video's tile",
  () =>
    Effect.gen(function* () {
      const agents = yield* FakeAgentDir;
      yield* agents.bin(
        "claude",
        `head -n 1 >/dev/null
echo '{"type":"control_request","request_id":"clip","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ffmpeg -i clip.mp4 out.mp4"}}}'
IFS= read -r answer
echo '{"type":"result","subtype":"success","result":"Done."}'`,
      );
      const ws = yield* Workspace;
      const server = yield* boardServer();
      const { id } = yield* createItem({ title: "Scene question" });
      const jobs = yield* makeRenders;
      yield* jobs.start({ item: id, command: render, output: "studio.mp4", scenes });
      yield* eventually(ws.exists("second"));

      const first = Option.getOrThrow(
        Option.fromUndefinedOr((yield* trackOf(server, id)).scenes[0]),
      );

      const query = "?id=" + encodeURIComponent(first.id);

      const edit = yield* server.sendJson("POST", "/api/item/edit" + query, {
        agent: "claude",
        body: "Shorten the opening",
        media: "clip.mp4",
      });

      expect(edit.status).toBe(200);
      yield* eventually(Effect.map(server.runs.pending(first.id), (pending) => pending.length > 0));
      const track = yield* trackOf(server, id);
      expect(track.rendering).toBe(true);
      expect(track.scenes[0]?.asking).toBe(true);
      expect(yield* decodedOf(gallery, yield* server.send("/api/items"))).toEqual([
        { id, running: true, approvals: 1 },
      ]);
      yield* server.sendJson("POST", "/api/item/edit/approval" + query, {
        request: "clip",
        answer: "deny",
      });
      yield* eventually(Effect.map(server.runs.isRunning(first.id), (running) => !running));
      expect(Option.getOrThrow(yield* jobs.current(id)).status).toBe("running");
      yield* ws.writeText("release", "");
      expect(Option.getOrThrow(yield* jobs.wait(id, "8 seconds")).status).toBe("done");
    }),
  15000,
);

live(
  "edits a playable scene while the next renders, then applies just that cut with undo",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const server = yield* boardServer();
      const item = yield* createItem({ title: "장면 편집" });
      const id = item.id;
      const jobs = yield* makeRenders;
      const output = "[9x16] studio.mp4";
      const path = yield* ws.abs(item.dir + "/" + output);
      yield* jobs.start({ item: id, command: singleProcess, output, scenes });
      yield* eventually(ws.exists("second"));
      yield* eventually(
        Effect.map(
          readRender(id),
          Option.exists((state) => state.scene?.index === 2),
        ),
      );
      const rendering = Option.getOrThrow(yield* readRender(id));
      expect(rendering.preview).toBeDefined();
      expect(rendering.progress.done).toBe(1);
      yield* eventually(
        Effect.map(trackOf(server, id), (track) => track.scenes[0]?.version !== undefined),
      );
      const during = yield* trackOf(server, id);
      expect(during).toMatchObject({
        rendering: true,
        joined: false,
        scenes: [
          { title: "Opening", start: 0, duration: 2 },
          { title: "Ending", start: 2 },
        ],
      });
      const first = Option.getOrThrow(Option.fromUndefinedOr(during.scenes[0]));
      expect(first.version).toBeNumber();
      expect(during.scenes[1]?.version).toBeUndefined();
      expect((yield* getItem(id)).media).toEqual([]);
      expect(yield* listItemIds()).toEqual([id]);
      const clip = yield* getItem(first.id);
      const asset = yield* ws.abs(clip.dir + "/clip.mp4");
      const cut = "/api/item/scene/trim?id=" + encodeURIComponent(first.id);
      const selection = { version: first.version ?? 0, start: 0.5, end: 1.5 };

      expect((yield* server.sendJson("POST", cut, selection)).status).toBe(200);
      expect((yield* probe(asset)).duration).toBeCloseTo(1, 1);
      expect((yield* server.sendJson("POST", cut, selection)).status).toBe(409);
      expect(Option.getOrThrow(yield* jobs.current(id)).status).toBe("running");
      yield* ws.writeText("release", "");
      const done = Option.getOrThrow(yield* jobs.wait(id, "10 seconds"));
      expect(done.status).toBe("done");
      const original = yield* probe(path);
      expect(original.duration).toBeCloseTo(3, 1);
      expect(original.videoStart).toBe(original.audioStart);
      const ready = yield* trackOf(server, first.id);
      expect(ready).toMatchObject({
        joined: true,
        scenes: [{ changed: true }, { changed: false, start: 2 }],
      });
      const apply = "/api/item/scenes/apply?id=" + encodeURIComponent(id);
      const versions = ready.scenes.map((s) => s.version ?? 0);
      const request = { batch: ready.batch, master: ready.master ?? 0, versions };

      expect((yield* server.sendJson("POST", apply, { ...request, versions: [0, 0] })).status).toBe(
        409,
      );
      expect((yield* server.sendJson("POST", apply, request)).status).toBe(200);
      const combined = yield* probe(path);

      expect(combined.duration).toBeCloseTo(2, 1);
      expect(combined.hasAudio).toBe(true);
      const after = yield* trackOf(server, id);
      expect(after.scenes.map((s) => s.version)).toEqual(versions);
      expect(after.scenes[0]?.changed).toBe(false);
      expect(
        (yield* server.sendJson("POST", "/api/item/history/undo?id=" + encodeURIComponent(id), {}))
          .status,
      ).toBe(200);
      expect((yield* probe(path)).duration).toBeCloseTo(3, 1);
      const undone = yield* trackOf(server, id);
      expect(undone).toMatchObject({
        conflict: false,
        scenes: [{ changed: true }, { start: 2 }],
      });
      yield* server.sendJson("POST", "/api/item/history/redo?id=" + encodeURIComponent(id), {});
      const redone = yield* trackOf(server, id);
      expect(redone).toMatchObject({
        conflict: false,
        scenes: [{ changed: false }, { start: 1 }],
      });
      yield* ws.writeText(item.dir + "/" + output, "newer full video");
      expect((yield* trackOf(server, id)).conflict).toBe(true);
      expect((yield* server.sendJson("POST", apply, request)).status).toBe(409);
      expect(yield* ws.readText(item.dir + "/" + output)).toBe("newer full video");
    }),
  20000,
);

live(
  "a stopped sequence keeps the movie intact and resumes after the last compatible clip",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const server = yield* boardServer();
      const item = yield* createItem({ title: "Interrupted" });
      const jobs = yield* makeRenders;
      const output = "video.mp4";
      yield* ws.writeText(item.dir + "/" + output, "original");
      yield* jobs.start({ item: item.id, command: render, output, scenes });
      yield* eventually(ws.exists("second"));
      yield* requestStop(item.id);
      const state = Option.getOrThrow(yield* jobs.wait(item.id, "5 seconds"));
      expect(state.status).toBe("stopped");
      expect(yield* ws.readText(item.dir + "/" + output)).toBe("original");
      const track = yield* trackOf(server, item.id);
      expect(track.rendering).toBe(false);
      expect(track.scenes[0]?.version).toBeNumber();
      expect(track.scenes[1]?.version).toBeUndefined();
      yield* ws.writeText("release", "");
      yield* jobs.start({
        item: item.id,
        command: render.replace("180x320", "360x640"),
        output,
        scenes,
      });
      const failed = Option.getOrThrow(yield* jobs.wait(item.id, "8 seconds"));
      expect(failed.status).toBe("failed");
      expect((yield* trackOf(server, item.id)).scenes[1]?.version).toBeUndefined();
      expect(yield* ws.readText(item.dir + "/" + output)).toBe("original");
      yield* jobs.start({ item: item.id, command: render, output, scenes });
      expect(Option.getOrThrow(yield* jobs.wait(item.id, "8 seconds")).status).toBe("done");
      const resumed = yield* trackOf(server, item.id);
      expect(resumed.scenes[0]?.id).toBe(track.scenes[0]?.id);
      expect(resumed.scenes[0]?.version).toBe(track.scenes[0]?.version);
      expect(resumed.joined).toBe(true);
    }),
  15000,
);
