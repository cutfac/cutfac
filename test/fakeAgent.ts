import { join } from "node:path";

import { Effect, FileSystem, Queue, Schema, Stream } from "effect";

import type { RunEvent } from "../src/core/agentParse.ts";
import { type BoardServer, decodedOf } from "./routeSupport.ts";
import { FakeAgentDir } from "./support.ts";

export const ended = (event: RunEvent) =>
  event.type === "done" || event.type === "error" || event.type === "stopped";

export const fakeClaude = Effect.gen(function* () {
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
if grep -q 'This one fails' "$call.stdin"; then echo 'boom' >&2; exit 1; fi
echo '{"type":"result","subtype":"success","session_id":"sess-'$n'","result":"Done."}'
`,
  );

  return { release: Effect.orDie(fs.writeFileString(join(fakes.dir, "release"), "")) };
});

const Prompt = Schema.fromJsonString(
  Schema.Struct({ message: Schema.Struct({ content: Schema.String }) }),
);

const recorded = (kind: "stdin" | "args") =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;
    const fs = yield* FileSystem.FileSystem;

    const names = (yield* fs.readDirectory(fakes.calls))
      .filter((name) => name.endsWith(`.${kind}`))
      .toSorted((a, b) => parseInt(a) - parseInt(b));

    return yield* Effect.forEach(names, (name) => fs.readFileString(join(fakes.calls, name)));
  }).pipe(Effect.orDie);

export const asked = Effect.gen(function* () {
  const lines = yield* recorded("stdin");

  return yield* Effect.forEach(lines, (line) =>
    Effect.map(
      Schema.decodeEffect(Prompt)(line),
      ({ message }) => /^Request: (.*)$/m.exec(message.content)?.[1],
    ),
  );
}).pipe(Effect.orDie);

export const flagged = (flag: string) =>
  Effect.map(recorded("args"), (calls) =>
    calls.map((args) => {
      const lines = args.split("\n");
      const at = lines.indexOf(flag);

      return at === -1 ? undefined : lines[at + 1];
    }),
  );

export const endings = Effect.fnUntraced(function* (
  server: BoardServer,
  id: string,
  total: number,
) {
  const { events } = yield* server.runs.subscribe(id);
  const seen = yield* Queue.unbounded<RunEvent["type"]>();

  yield* events.pipe(
    Stream.filter(ended),
    Stream.take(total),
    Stream.runForEach((event) => Effect.asVoid(Queue.offer(seen, event.type))),
    Effect.forkScoped,
  );

  return seen;
});

export const ask = Effect.fnUntraced(function* (
  server: BoardServer,
  body: string,
  settings: Schema.JsonObject = {},
) {
  const response = yield* server.sendJson("POST", "/api/item/edit?id=clip", {
    agent: "claude",
    body,
    ...settings,
  });

  return yield* decodedOf(
    Schema.Struct({ feedbackId: Schema.String, sent: Schema.String, item: Schema.Unknown }),
    response,
  );
});
