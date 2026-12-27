import { Context, Effect, Option, Result, Schema } from "effect";

import { Conflict, InvalidRequest, WorkspaceError } from "./errors.ts";
import { planFile } from "./itemLock.ts";
import { NO_REVISION, derivedPlanning, textRevision } from "./itemRevision.ts";
import type { Item } from "./items.ts";
import { Planning, priorPlanning } from "./planning.ts";
import { canvasOf } from "./planningCanvas.ts";
import { Workspace } from "./workspace.ts";

export { planFile, withPlanningWrite } from "./itemLock.ts";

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

const planningText = Effect.fnUntraced(function* (item: Item) {
  const ws = yield* Workspace;
  const file = planFile(item);

  if (!(yield* ws.exists(file))) return Option.none<string>();

  return Option.some(yield* ws.readText(file));
});

/** The token of planning.json's text; while it is absent, of the item its book is derived from. */
const revisionOf = (item: Item, text: Option.Option<string>) =>
  Option.match(text, {
    onNone: () => Effect.succeed(derivedPlanning(item.revision)),
    onSome: textRevision,
  });

const bookOf = Effect.fnUntraced(function* (item: Item, text: Option.Option<string>) {
  if (Option.isNone(text)) return priorPlanning(item.doc.created ?? "", item.doc.feedback);
  const book = yield* decode(text.value).pipe(Effect.mapError(unreadable));

  if (book.created !== (item.doc.created ?? "")) return yield* conflict();

  if (!consistent(book)) return yield* unreadable();

  return book;
});

/** The plan and the token of the bytes it was read from, for a write to check against. */
export const loadPlanning = Effect.fn("planning.load")(function* (item: Item) {
  const text = yield* planningText(item);

  return { book: yield* bookOf(item, text), revision: yield* revisionOf(item, text) };
});

export const readPlanning = Effect.fn("planning.read")(function* (item: Item) {
  return (yield* loadPlanning(item)).book;
});

const shownPlanning = (book: Planning) => ({ planning: { ...book, canvas: canvasOf(book) } });

export const planningAnswer = ({ book, revision }: { book: Planning; revision: string }) => ({
  ...shownPlanning(book),
  revision,
});

/** The plan as the board shows it, with the token of the bytes read, even if they don't decode. */
export const planningRevisionDetail = Effect.fn("planning.revisionDetail")(function* (item: Item) {
  const read = yield* Effect.result(planningText(item));

  if (Result.isFailure(read))
    return { shown: { planningError: read.failure.message }, revision: NO_REVISION };
  const text = read.success;
  const revision = yield* revisionOf(item, text);

  const shown = yield* bookOf(item, text).pipe(
    Effect.match({
      onSuccess: shownPlanning,
      onFailure: (error) => ({ planningError: error.message }),
    }),
  );

  return { shown, revision };
});

export const planningDetail = Effect.fn("planning.detail")(function* (item: Item) {
  return (yield* planningRevisionDetail(item)).shown;
});

/** Recheck permission under the lock, after staging stills but before publishing any files. */
export const BeforePlanningCommit = Context.Reference<
  Effect.Effect<void, Conflict | InvalidRequest | WorkspaceError, Workspace>
>("cutfac/BeforePlanningCommit", { defaultValue: () => Effect.void });

/** Validate the exact bytes first, so rejected books never publish the pictures they refer to. */
export const commitPlanning = Effect.fn("planning.save")(function* <E, R>(
  item: Item,
  book: Planning,
  publish: Effect.Effect<void, E, R>,
) {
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

  yield* Effect.flatten(BeforePlanningCommit);
  yield* publish;
  yield* ws.writeText(planFile(item), content);

  return { book: saved, revision: yield* textRevision(content) };
});

export const savePlanning = (item: Item, book: Planning) => commitPlanning(item, book, Effect.void);

export const writePlanning = Effect.fn("planning.write")(function* (item: Item, book: Planning) {
  return (yield* savePlanning(item, book)).book;
});
