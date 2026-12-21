import { describe, expect } from "bun:test";
import { join } from "node:path";

import { Effect, FileSystem, Layer, Queue, Schema, Stream } from "effect";

import type { RunEvent } from "../src/core/agentParse.ts";
import { getItem } from "../src/core/items.ts";
import { testEffect } from "./effect.ts";
import { type BoardServer, boardServer, decodedOf } from "./routeSupport.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("Canvas server"), fakeAgents));

const ended = (event: RunEvent) =>
  event.type === "done" || event.type === "error" || event.type === "stopped";

const fakeClaude = Effect.gen(function* () {
  const fakes = yield* FakeAgentDir;
  const fs = yield* FileSystem.FileSystem;

  yield* fakes.bin(
    "claude",
    `n=$(ls "${fakes.calls}" | grep -c stdin)
call="${fakes.calls}/$n"
printf '%s\n' "$@" > "$call.args"
head -n 1 > "$call.stdin"
echo '{"type":"system","subtype":"init","session_id":"sess-'$n'"}'
while [ ! -f "${fakes.dir}/release" ]; do sleep 0.02; done
echo '{"type":"result","subtype":"success","session_id":"sess-'$n'","result":"Done."}'
`,
  );

  return { release: Effect.orDie(fs.writeFileString(join(fakes.dir, "release"), "")) };
});

const endings = Effect.fnUntraced(function* (server: BoardServer, id: string) {
  const { events } = yield* server.runs.subscribe(id);
  const seen = yield* Queue.unbounded<RunEvent["type"]>();

  yield* events.pipe(
    Stream.filter(ended),
    Stream.take(2),
    Stream.runForEach((event) => Effect.asVoid(Queue.offer(seen, event.type))),
    Effect.forkScoped,
  );

  return seen;
});

describe("canvas requests on the board server", () => {
  it.live(
    "a canvas request sent with steer waits for its turn instead of steering the running agent",
    () =>
      Effect.gen(function* () {
        const { release } = yield* fakeClaude;
        const server = yield* boardServer();

        const Receipt = Schema.Struct({
          feedbackId: Schema.String,
          sent: Schema.String,
          steered: Schema.optional(Schema.Boolean),
        });

        yield* server.sendJson("POST", "/api/items", { title: "Clip" });

        const first = yield* decodedOf(
          Receipt,
          yield* server.sendJson("POST", "/api/item/edit?id=clip", {
            agent: "claude",
            body: "First",
          }),
        );

        const second = yield* decodedOf(
          Receipt,
          yield* server.sendJson("POST", "/api/item/edit?id=clip", {
            agent: "claude",
            body: "Tidy the canvas",
            delivery: "steer",
            canvas: { selected: [] },
          }),
        );

        expect(second.feedbackId).not.toBe(first.feedbackId);
        expect(second.steered).toBeUndefined();

        const stored = yield* getItem("clip");

        expect(stored.doc.feedback).toHaveLength(2);
        expect(stored.doc.feedback.at(-1)?.canvas).toEqual({
          selected: [],
          revision: 0,
          fingerprints: {},
        });
        expect(stored.doc.feedback.at(-1)?.waiting).toBe("claude");

        const after = yield* endings(server, "clip");

        yield* release;
        expect(yield* Queue.takeN(after, 2)).toEqual(["done", "done"]);
      }),
  );
});
