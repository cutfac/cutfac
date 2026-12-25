import { Effect, Schema } from "effect";

import { sha256 } from "./crypto.ts";
import { Conflict, NotFound } from "./errors.ts";
import { fileKey } from "./fileName.ts";
import { nowIso } from "./time.ts";
import { Delivery, type Order, type Revision, Ticket } from "./trialSchema.ts";
import { Workspace } from "./workspace.ts";

const folder = Effect.fn("trial.folder")(function* (access: string) {
  return "orders/" + fileKey(yield* sha256(access));
});

const version = (root: string, round: number) => root + "/v" + fileKey(String(round));

export const submitOrder = Effect.fn("trial.submit")(function* (access: string, order: Order) {
  const ws = yield* Workspace;
  const root = yield* folder(access);

  return yield* ws.exclusive(
    root,
    Effect.gen(function* () {
      const path = root + "/request.yaml";

      if (yield* ws.exists(path)) {
        const existing = yield* ws.readYaml(path, Ticket);

        if (!Schema.toEquivalence(Ticket.fields.order)(existing.order, order))
          return yield* new Conflict({ message: "Already submitted" });

        return;
      }

      yield* ws.mkdir(version(root, 1));
      yield* ws.writeYaml(path, Ticket, { order, created: yield* nowIso, changes: [] });
    }),
  );
});

const missing = () => new NotFound({ message: "Unknown request or file" });

const readStatus = Effect.fn("trial.read")(function* (root: string) {
  const ws = yield* Workspace;
  const path = root + "/request.yaml";

  if (!(yield* ws.exists(path))) return yield* missing();
  const request = yield* ws.readYaml(path, Ticket);
  const deliveries: Array<typeof Delivery.Type> = [];

  for (let round = 1; round <= request.changes.length + 1; round++) {
    const dir = version(root, round);
    const manifest = dir + "/ready.yaml";

    if (!(yield* ws.exists(manifest))) break;
    const delivery = yield* ws.readYaml(manifest, Delivery);
    const entries = yield* ws.list(dir);

    if (
      !delivery.files.every((name) =>
        entries.some((entry) => entry.name === name && !entry.dir && entry.size > 0),
      )
    )
      break;
    deliveries.push(delivery);
  }

  return { ...request, deliveries };
});

export const orderStatus = Effect.fn("trial.status")(function* (access: string) {
  return yield* readStatus(yield* folder(access));
});

export const requestChanges = Effect.fn("trial.change")(function* (
  access: string,
  revision: typeof Revision.Type,
) {
  const root = yield* folder(access);
  const ws = yield* Workspace;
  yield* ws.exclusive(
    root,
    Effect.gen(function* () {
      const { order, created, changes, deliveries } = yield* readStatus(root);

      if (revision.round !== changes.length + 1 || revision.round !== deliveries.length)
        return yield* new Conflict({ message: "Refresh the delivery" });
      yield* ws.mkdir(version(root, revision.round + 1));
      yield* ws.writeYaml(root + "/request.yaml", Ticket, {
        order,
        created,
        changes: [...changes, { ...revision, created: yield* nowIso }],
      });
    }),
  );
});

export const deliveredFile = Effect.fn("trial.file")(function* (
  access: string,
  round: number,
  name: string,
) {
  const root = yield* folder(access);
  const { deliveries } = yield* readStatus(root);

  if (deliveries[round - 1]?.files.includes(name) !== true) return yield* missing();
  const ws = yield* Workspace;

  return yield* ws.abs(version(root, round) + "/" + fileKey(name));
});
