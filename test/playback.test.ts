import { expect } from "bun:test";

import { Effect, Layer } from "effect";

import { playbackRequest } from "../electron/playback.ts";
import { Workspace } from "../src/core/workspace.ts";
import { it, testEffect } from "./effect.ts";
import { boardServer } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const origin = "http://localhost:5173";

const server = { url: "http://127.0.0.1:8765", playbackId: "active" };

const local = testEffect(Layer.merge(tempWorkspace("Playback"), fakeAgents));

const ok = () => Promise.resolve(new Response());

local.live("the desktop player can seek in a workspace file from a different board origin", () =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const { send } = yield* boardServer();
    const run = Effect.runPromiseWith(yield* Effect.context<never>());

    yield* ws.writeBytes("items/clip/a b.mp4", new Uint8Array([1, 2, 3, 4, 5]));

    const request = new Request("cutfac-playback://active/files/items/clip/a%20b.mp4?v=1", {
      headers: { range: "bytes=2-3" },
    });

    const response = yield* playbackRequest(
      Object.assign(request, { initiatorOrigin: origin }),
      origin,
      server,
      (url, init) => run(send(url.slice(server.url.length), init)),
    );

    expect(response.status).toBe(206);
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    expect(response.headers.get("content-range")).toBe("bytes 2-3/5");
    expect([...new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()))]).toEqual([
      3, 4,
    ]);
  }),
);

it.effect("only the current board can read playback data, even with a matching Origin header", () =>
  Effect.gen(function* () {
    for (const [path, initiatorOrigin, method, expected] of [
      ["active/api/item?id=clip", origin, "GET", 200],
      ["active/api/item/preview?id=clip", origin, "GET", 200],
      ["active/api/item?id=clip", "http://localhost:5174", "GET", 403],
      ["active/files/a.mp4", "null", "GET", 403],
      ["previous/files/a.mp4", origin, "GET", 403],
      ["active/api/item?id=clip", origin, "POST", 403],
      ["active/api/events", origin, "GET", 403],
    ] as const) {
      const request = new Request(`cutfac-playback://${path}`, { headers: { origin }, method });
      const caller = Object.assign(request, { initiatorOrigin });
      const response = yield* playbackRequest(caller, origin, server, ok);
      expect(response.status).toBe(expected);
    }
  }),
);
