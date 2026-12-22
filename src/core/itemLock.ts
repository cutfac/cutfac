import { Effect, Predicate } from "effect";

import { Conflict, WorkspaceError } from "./errors.ts";
import { type Lease, type LockOptions, acquireLock } from "./fileLock.ts";
import { fileKey } from "./fileName.ts";
import { lockName } from "./itemOnDisk.ts";
import { isItemId, itemDir } from "./itemRead.ts";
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

const withLease = Effect.fnUntraced(function* <A, E, R>(
  kind: Kind,
  item: Pick<Item, "id">,
  work: (lease: Lease) => Effect.Effect<A, E, R>,
  wait = WAITS[kind],
) {
  const ws = yield* Workspace;
  const name = yield* lockName(item.id);

  return yield* ws.exclusive(
    kind + ":" + name,
    Effect.scoped(
      Effect.gen(function* () {
        const lease = yield* acquireLock(lockPath(kind, name), wait).pipe(
          Effect.catchTag("LockBusy", () => Effect.fail(conflictFor(kind))),
        );

        return yield* mapLockErrors(work(lease), kind);
      }),
    ),
  );
});

/** The lease is named by `lockName`, in this process and in the lock file. */
export function withItemLease<A, E, R>(
  kind: Kind,
  item: Pick<Item, "id">,
  work: (lease: Lease) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | Conflict | WorkspaceError, R | Workspace> {
  return withLease(kind, item, work);
}

/**
 * A commit can make several writes, including rollbacks in other stores. Fence each at the
 * Workspace boundary, not just the first. A nested lock inherits the enclosing fences.
 */
const fenced = Effect.fnUntraced(function* <A, E, R>(lease: Lease, work: Effect.Effect<A, E, R>) {
  const ws = yield* Workspace;

  const lost = new WorkspaceError({
    message: "Another process took over while saving. Check the latest version before continuing.",
  });

  const held = lease.check.pipe(Effect.catchTag("LockLost", () => Effect.fail(lost)));
  const publish = (save: Effect.Effect<void, WorkspaceError>) => Effect.andThen(held, save);

  return yield* work.pipe(
    Effect.provideService(Workspace, {
      ...ws,
      writeText: (file, text) => publish(ws.writeText(file, text)),
      writeBytes: (file, bytes) => publish(ws.writeBytes(file, bytes)),
      writeYaml: (file, schema, value) => publish(ws.writeYaml(file, schema, value)),
      importFile: (from, to) => publish(ws.importFile(from, to)),
      copy: (from, to) => publish(ws.copy(from, to)),
      copyTree: (from, to) => publish(ws.copyTree(from, to)),
      publish: (from, to) => publish(ws.publish(from, to)),
      // A lost outer lease must not prevent releasing inner locks or discarding private copies.
      remove: (file) =>
        file.startsWith(`${STATE_DIR}/`) || file.includes("/.staged-")
          ? ws.remove(file)
          : publish(ws.remove(file)),
    }),
    Effect.mapError((error) => (error === lost ? new Conflict({ message: lost.message }) : error)),
  );
});

const guarded = <A, E, R>(
  kind: Kind,
  item: Pick<Item, "id">,
  work: Effect.Effect<A, E, R>,
  wait?: LockOptions,
) => withLease(kind, item, (lease) => fenced(lease, work), wait);

/** Wait up to a minute for another process's style check or publish. Never replay the work. */
export const withFilmLockWaiting = <A, E, R>(
  item: Pick<Item, "id">,
  work: Effect.Effect<A, E, R>,
) => guarded("composition", item, work, { timeoutMs: 60_000, maxDelayMs: 100 });

export const planFile = (item: Pick<Item, "dir">) => `${item.dir}/planning.json`;

/** The first book is derived from item.yaml. Hold both leases before reading that dependency. */
export const withPlanningWrite = <A, E, R>(
  id: string,
  work: Effect.Effect<A, E, R>,
  dependency: "book" | "item" = "book",
) =>
  guarded(
    "planning",
    { id },
    Effect.gen(function* () {
      const ws = yield* Workspace;

      if (
        dependency === "book" &&
        isItemId(id) &&
        (yield* ws.exists(planFile({ dir: itemDir(ws, id) })))
      )
        return yield* work;

      return yield* guarded("item", { id }, work);
    }),
  );

export function withItemLock<A, E, R>(
  kind: Kind,
  item: Pick<Item, "id">,
  work: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | Conflict | WorkspaceError, R | Workspace> {
  return kind === "planning" ? withPlanningWrite(item.id, work) : guarded(kind, item, work);
}
