import { Effect, Predicate } from "effect";

import { Conflict, type WorkspaceError } from "./errors.ts";
import { type Lease, type LockOptions, acquireLock } from "./fileLock.ts";
import { fileKey } from "./fileName.ts";
import { lockName } from "./itemOnDisk.ts";
import type { Item } from "./items.ts";
import { Workspace } from "./workspace.ts";
import { STATE_DIR } from "./workspaceRoot.ts";

// Taken in this order, each only when needed: composition → planning → history → item.
type Kind = "planning" | "composition" | "history" | "item";

const FOLDERS: Record<Kind, string> = {
  planning: "planning",
  composition: "compositions",
  history: "histories",
  item: "items",
};

const lockPath = (kind: Kind, id: string) => `${STATE_DIR}/${FOLDERS[kind]}/${fileKey(id)}.lock`;

const CONFLICT: Record<Kind, string> = {
  composition: "This edit is being saved. Read the latest composition and try again.",
  planning: "The plan is being saved. Try again.",
  history: "Another process kept this video's history busy for 10 s. Try again.",
  item: "Another process kept this item busy for 10 s. Try again.",
};

const conflictFor = (kind: Kind) => new Conflict({ message: CONFLICT[kind] });

const WAITS: Record<Kind, LockOptions> = {
  composition: { timeoutMs: 0 },
  planning: { timeoutMs: 5_000, baseDelayMs: 5, maxDelayMs: 100 },
  history: { timeoutMs: 10_000, baseDelayMs: 5, maxDelayMs: 100 },
  item: { timeoutMs: 10_000, baseDelayMs: 5, maxDelayMs: 100 },
};

const mapLockErrors = <A, E, R>(effect: Effect.Effect<A, E, R>, kind: Kind) =>
  effect.pipe(
    Effect.catchIf(
      (error) => Predicate.isTagged(error, "LockBusy") || Predicate.isTagged(error, "LockLost"),
      () => Effect.fail(conflictFor(kind)),
    ),
  );

/** The lease is named by `lockName`, in this process and in the lock file. */
export function withItemLease<A, E, R>(
  kind: Kind,
  item: Pick<Item, "id">,
  work: (lease: Lease) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | Conflict | WorkspaceError, R | Workspace> {
  return Effect.gen(function* () {
    const ws = yield* Workspace;
    const name = yield* lockName(item.id);

    return yield* ws.exclusive(
      kind + ":" + name,
      Effect.scoped(
        Effect.gen(function* () {
          const lease = yield* acquireLock(lockPath(kind, name), WAITS[kind]).pipe(
            Effect.catchTag("LockBusy", () => Effect.fail(conflictFor(kind))),
          );

          return yield* mapLockErrors(work(lease), kind);
        }),
      ),
    );
  });
}

// The board and an agent's MCP server can publish from different processes.
export function withItemLock<A, E, R>(
  kind: Kind,
  item: Pick<Item, "id">,
  work: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | Conflict | WorkspaceError, R | Workspace> {
  return withItemLease(kind, item, () => work);
}
