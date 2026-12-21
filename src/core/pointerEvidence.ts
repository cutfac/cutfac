import { Cache, type Crypto, Effect, Option, Result, Schema } from "effect";

import { secondsAt, totalFrames } from "./composition.ts";
import { describeFilm, loadFilm, sourceFile } from "./compositionRevision.ts";
import { WorkspaceError } from "./errors.ts";
import { itemOnDisk } from "./itemPointers.ts";
import { getItem, type Item, ITEM_FILE, itemDir, requireItemDir } from "./itemRead.ts";
import { planTitle } from "./planning.ts";
import { planFile, readPlanning } from "./planningFile.ts";
import {
  type CurrentFilm,
  observationFor,
  PartEvidence,
  partEvidence,
} from "./pointerPartEvidence.ts";
import { readRender } from "./renderState.ts";
import { videoId } from "./sceneSchema.ts";
import { type ItemPointer, ItemStatus, type PointerObservation } from "./schema.ts";
import { liveTakes } from "./variantTakes.ts";
import { Workspace } from "./workspace.ts";

const CompositionDetail = Schema.Struct({
  path: Schema.String,
  scenes: Schema.Int,
  seconds: Schema.Finite,
  width: Schema.Int,
  height: Schema.Int,
  output: Schema.String,
});

const PlanDetail = Schema.Struct({
  version: Schema.String,
  kind: Schema.Literals(["ideas", "outline", "board"]),
  title: Schema.String,
  shots: Schema.optionalKey(Schema.Int),
  path: Schema.optionalKey(Schema.String),
});

const older = "may be older than the composition";

export const quotePointerData = (value: string) =>
  JSON.stringify(value)
    .replaceAll("\u0085", "\\u0085")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

const OutputMedia = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literals(["video", "image"]),
  note: Schema.optionalKey(Schema.Literal(older)),
});

export const PointerEvidence = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("available"),
    id: Schema.String,
    title: Schema.String,
    part: Schema.optionalKey(PartEvidence),
    status: ItemStatus,
    absDir: Schema.String,
    composition: Schema.optionalKey(CompositionDetail),
    plan: Schema.optionalKey(PlanDetail),
    media: Schema.optionalKey(OutputMedia),
    busy: Schema.optionalKey(Schema.Literal("variants")),
    notes: Schema.optionalKey(Schema.Array(Schema.String)),
    read: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    state: Schema.Literals(["missing", "replaced", "unavailable"]),
    id: Schema.String,
    title: Schema.String,
    part: Schema.optionalKey(PartEvidence),
  }),
]);

export type PointerEvidence = typeof PointerEvidence.Type;

const editableFilm = Effect.fnUntraced(function* (item: Item) {
  const ws = yield* Workspace;
  const file = sourceFile(item);

  if (!(yield* ws.exists(file)))
    return Option.none<CurrentFilm & { detail: typeof CompositionDetail.Type }>();
  const film = yield* loadFilm(item);

  // The history head can lag external edits. Compare live stamps without ever hashing media.
  const identity = Effect.fnUntraced(function* (path: string) {
    const stamp = yield* ws.fastIdentity(path);

    if (Option.isNone(stamp))
      return yield* new WorkspaceError({ message: `No reliable file stamp for ${path}` });

    return stamp.value;
  });

  const revision = yield* Effect.cached(
    describeFilm(item, film).pipe(
      Effect.provideService(Workspace, { ...ws, identity }),
      Effect.map((current) => current.revision),
      Effect.option,
    ),
  );

  const detail = {
    path: yield* ws.abs(file),
    scenes: film.scenes.length,
    seconds: secondsAt(film.fps, totalFrames(film)),
    width: film.width,
    height: film.height,
    output: film.output,
  };

  return Option.some({ film, detail, revision });
});

const savedPlan = Effect.fnUntraced(function* (item: Item) {
  const ws = yield* Workspace;
  const file = planFile(item);
  const path = (yield* ws.exists(file)) ? { path: yield* ws.regularFile(file) } : {};
  const book = yield* readPlanning(item);
  const current = book.versions.find((version) => version.id === book.current);

  if (current === undefined) return Option.none<typeof PlanDetail.Type>();
  const { value } = current;

  return Option.some({
    version: current.id,
    kind: value.kind,
    title: planTitle(value),
    ...(value.kind === "board" && { shots: value.plan.shots.length }),
    ...path,
  });
});

const mediaPriority = (file: Item["media"][number]) => (file.kind === "video" ? 0 : 1);

interface MediaSelection {
  readonly busy?: "variants";
  readonly media?: typeof OutputMedia.Type;
  readonly note?: string;
}

const outputMedia = Effect.fnUntraced(function* (
  item: Item,
  output: string | undefined,
  temporary: ReadonlySet<string | undefined>,
) {
  if (output !== undefined && temporary.has(output)) return { busy: "variants" as const };

  const candidates = item.media
    .filter((file) => file.size > 0 && (output === undefined || output === file.name))
    .toSorted((a, b) => mediaPriority(a) - mediaPriority(b));

  const target = output ?? candidates[0]?.name;

  if (target === undefined) return {};

  const ws = yield* Workspace;
  const render = Option.getOrUndefined(yield* readRender(item.id));
  const renderTarget = render?.output?.split(/[\\/]/).at(-1);

  const rendering = (name: string) =>
    render?.status === "running" &&
    (render.first === true || renderTarget === undefined || name === renderTarget);

  const selection: MediaSelection = {
    ...(temporary.has(target) && { busy: "variants" }),
    ...(rendering(target) && { note: "A render is in progress; its output isn't ready yet." }),
  };

  if (render?.first === true && render.status !== "done") return selection;

  const available = candidates.filter((file) => !temporary.has(file.name) && !rendering(file.name));

  if (available.length === 0) return selection;

  const media = yield* Effect.firstSuccessOf(
    available.map((file) =>
      Effect.map(ws.regularFile(`${item.dir}/${file.name}`), (path): typeof OutputMedia.Type => ({
        path,
        kind: file.kind,
        ...(file.name === output && { note: older }),
      })),
    ),
  );

  return { ...selection, media };
});

const readSource = Effect.fn("pointerEvidence.read")(function* (item: Item, absDir: string) {
  const notes: string[] = [];

  const detail = <A, E>(result: Result.Result<Option.Option<A>, E>, name: string) => {
    if (Result.isSuccess(result)) return result.success;
    notes.push(`${name} could not be read.`);

    return Option.none<A>();
  };

  const loaded = yield* Effect.result(editableFilm(item));
  const saved = detail(loaded, "composition.json");
  const output = Option.getOrUndefined(saved)?.film.output;
  const temporary = liveTakes(item, output);
  const composition = Option.filter(saved, (current) => !temporary.has(current.film.output));
  const plan = detail(yield* Effect.result(savedPlan(item)), "planning.json");

  // Only a video with no composition can use another root file as its output.
  const { note, ...selection }: MediaSelection = Result.isFailure(loaded)
    ? {}
    : yield* outputMedia(item, output, temporary).pipe(
        Effect.orElseSucceed(() => ({ note: "Output media could not be read." })),
      );

  if (note !== undefined) notes.push(note);

  const args = `{id:${quotePointerData(item.id)}}`;

  const evidence = {
    state: "available",
    id: item.id,
    title: item.doc.title,
    status: item.doc.status,
    absDir,
    ...(Option.isSome(composition) && { composition: composition.value.detail }),
    ...(Option.isSome(plan) && { plan: plan.value }),
    ...selection,
    ...(notes.length > 0 && { notes }),
    read: [...(Option.isSome(composition) ? [`compose(${args})`] : []), `get_item(${args})`],
  } satisfies PointerEvidence;

  return { evidence, current: composition };
});

const readIdentity = Effect.fn("pointerEvidence.identity")(
  function* (id: string) {
    const ws = yield* Workspace;
    const dir = yield* requireItemDir(id);
    yield* ws.regularFile(`${dir}/${ITEM_FILE}`);
    const item = yield* getItem(id);

    const details = yield* Effect.cached(
      readSource(item, yield* ws.abs(dir)).pipe(Effect.provideService(Workspace, ws)),
    );

    return { state: "available" as const, created: item.doc.created, details };
  },
  Effect.catchTag("NotFound", () => Effect.succeed({ state: "missing" as const })),
  Effect.orElseSucceed(() => ({ state: "unavailable" as const })),
);

/** The id as the item's folder is spelled on disk, or as given when no such folder is reached. */
export const spelledOnDisk = (id: string) =>
  Effect.map(
    itemOnDisk(id),
    Option.getOrElse(() => id),
  );

/**
 * Share reads within one result, never titles observed on different messages. Each video is read
 * by its folder's spelling now; what was observed is matched by the id the message stored.
 */
export const pointerBatch = Effect.gen(function* () {
  const ws = yield* Workspace;
  const sources = yield* Cache.make({ lookup: readIdentity, capacity: Infinity });
  const spellings = yield* Cache.make({ lookup: spelledOnDisk, capacity: Infinity });

  return Effect.fn("pointerEvidence.resolve")(function* (
    ownerId: string,
    pointers: ReadonlyArray<ItemPointer>,
    observations: ReadonlyArray<PointerObservation> = [],
  ): Effect.fn.Return<ReadonlyArray<PointerEvidence>, never, Crypto.Crypto> {
    const owner = yield* Cache.get(spellings, ownerId);
    const parent = videoId(owner);

    return yield* Effect.forEach(pointers, (pointer, index) =>
      Effect.gen(function* () {
        const { created } = pointer.item;
        const { part } = pointer;
        const id = yield* Cache.get(spellings, pointer.item.id);
        const seen = Option.getOrUndefined(observationFor(pointer, observations[index]));

        const source =
          id === owner || id === parent
            ? { state: "unavailable" as const }
            : yield* Cache.get(sources, id);

        const { evidence, current } =
          source.state === "available" && (created === undefined || source.created === created)
            ? yield* source.details
            : {
                evidence: {
                  state: source.state === "available" ? ("replaced" as const) : source.state,
                  id,
                  title: seen?.title ?? id,
                },
                current: Option.none<CurrentFilm>(),
              };

        if (part === undefined) return evidence;

        return {
          ...evidence,
          part: yield* partEvidence(ws, itemDir(ws, owner), part, seen, current),
        };
      }),
    );
  });
});

export const resolveItemPointers = Effect.fn("pointerEvidence.resolveItemPointers")(function* (
  ownerId: string,
  pointers: ReadonlyArray<ItemPointer>,
  observations?: ReadonlyArray<PointerObservation>,
) {
  const resolve = yield* pointerBatch;

  return yield* resolve(ownerId, pointers, observations);
});
