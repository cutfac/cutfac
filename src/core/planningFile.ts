import { Effect, Schema } from "effect";

import { Conflict, InvalidRequest, WorkspaceError } from "./errors.ts";
import type { Item } from "./items.ts";
import { Planning, priorPlanning } from "./planning.ts";
import { canvasOf } from "./planningCanvas.ts";
import { Workspace } from "./workspace.ts";

export const planFile = (item: Item) => `${item.dir}/planning.json`;

const json = Schema.fromJsonString(Planning);

const decode = Schema.decodeEffect(json);

const encode = Schema.encodeEffect(json);

const conflict = () =>
  new Conflict({
    message: "The plan changed elsewhere. Open the latest version or save your edits separately.",
  });

const unreadable = () =>
  new WorkspaceError({ message: "Cannot read planning.json. Your plan has not been overwritten." });

const consistent = (book: Planning) => {
  const ids = new Set(book.versions.map((v) => v.id));

  return (
    ids.size === book.versions.length &&
    (book.current === undefined || ids.has(book.current)) &&
    new Set(book.drafts.map((d) => d.base)).size === book.drafts.length &&
    book.drafts.every(
      (d) => book.versions.find((v) => v.id === d.base)?.value.kind === d.value.kind,
    )
  );
};

const accepted = (item: Item, book: Planning) =>
  book.created === (item.doc.created ?? "") && consistent(book);

export const readPlanning = Effect.fn("planning.read")(function* (item: Item) {
  const ws = yield* Workspace;
  const file = planFile(item);

  if (!(yield* ws.exists(file))) return priorPlanning(item.doc.created ?? "", item.doc.feedback);
  const book = yield* decode(yield* ws.readText(file)).pipe(Effect.mapError(unreadable));

  if (book.created !== (item.doc.created ?? "")) return yield* conflict();

  if (!consistent(book)) return yield* unreadable();

  return book;
});

export const planningDetail = Effect.fn("planning.detail")(function* (item: Item) {
  return yield* readPlanning(item).pipe(
    Effect.match({
      onSuccess: (planning) => ({ planning: { ...planning, canvas: canvasOf(planning) } }),
      onFailure: (error) => ({ planningError: error.message }),
    }),
  );
});

export const writePlanning = Effect.fn("planning.write")(function* (item: Item, book: Planning) {
  const ws = yield* Workspace;

  const saved = { ...book, revision: (book.revision ?? 0) + 1 };

  const content = yield* encode(saved).pipe(
    Effect.mapError(() => new InvalidRequest({ message: "This plan could not be saved." })),
  );

  const readable = yield* decode(content).pipe(
    Effect.map((decoded) => accepted(item, decoded)),
    Effect.orElseSucceed(() => false),
  );

  if (!readable) return yield* new InvalidRequest({ message: "This plan could not be saved." });

  yield* ws.writeText(planFile(item), content);

  return saved;
});
