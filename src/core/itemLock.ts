import { Clock, Effect, Option, Schema } from "effect";

import { Conflict } from "./errors.ts";
import { fileKey } from "./fileName.ts";
import type { Item } from "./items.ts";
import { processAlive } from "./process.ts";
import { Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

type Kind = "planning" | "composition";

const acquire = Effect.fnUntraced(function* (item: Pick<Item, "id">, kind: Kind) {
  const ws = yield* Workspace;
  const folder = `${STATE_DIR}/${kind === "composition" ? "compositions" : "planning"}`;
  const lock = `${folder}/${fileKey(item.id)}.lock`;
  yield* ws.safeDirectory(folder);
  const claim = ws.claimFile(lock, String(process.pid));

  if (yield* claim) return lock;

  const conflict = new Conflict({
    message:
      kind === "composition"
        ? "This edit is being saved. Read the latest composition and try again."
        : "The plan is being saved. Try again.",
  });

  const data = yield* ws.peekText(yield* ws.regularFile(lock), 32);

  const owner = Schema.decodeOption(
    Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
  )(data);

  const age = (yield* Clock.currentTimeMillis) - (yield* ws.stat(lock)).mtime;

  if (Option.isSome(owner) ? yield* processAlive(owner.value) : age < 30000) return yield* conflict;
  yield* ws.remove(lock);

  if (!(yield* claim)) return yield* conflict;

  return lock;
});

// The board and an agent's MCP server can publish from different processes.
export function withItemLock<A, E, R>(
  kind: Kind,
  item: Pick<Item, "id">,
  work: Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const ws = yield* Workspace;

    return yield* ws.exclusive(
      kind + ":" + item.id,
      Effect.acquireUseRelease(
        acquire(item, kind),
        () => work,
        (file) => Effect.ignore(ws.remove(file)),
      ),
    );
  });
}
