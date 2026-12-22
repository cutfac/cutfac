import { Effect, Option, Result, Schema } from "effect";

import { type LiveComposition, secondsAt, timeline } from "./composition.ts";
import { liveComposition, withFilmLock } from "./compositionStore.ts";
import { newUuid } from "./crypto.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import type { FilmRowRequest } from "./filmRowSchema.ts";
import { stageSceneStills, type SceneStill } from "./filmRowStills.ts";
import { checkMatch, checkOwner, NO_REVISION, ownerOf, staleRevision } from "./itemRevision.ts";
import { getItem, type Item } from "./items.ts";
import type { Planning, PlanVersion } from "./planning.ts";
import { applyCanvasOps, canvasOf, type CanvasOp } from "./planningCanvas.ts";
import { commitPlanning, loadPlanning, readPlanning, withPlanningWrite } from "./planningFile.ts";
import { sceneDigest } from "./sceneDigest.ts";
import { Concept } from "./storyboard.ts";
import { nowIso } from "./time.ts";

const invalid = (message: string) => new InvalidRequest({ message });

const changed = () => new Conflict({ message: "The video changed. Make the row again." });

const rowTaken = () =>
  new Conflict({ message: "That storyboard row already exists. Choose another row ID." });

const rowState = (book: Planning, rowId: string): "free" | "film" | "taken" => {
  const existing = canvasOf(book).items.find((entry) => entry.id === rowId);

  if (existing === undefined) return "free";

  return existing.kind === "row" &&
    book.versions.some((version) => version.id === existing.version && version.origin === "film")
    ? "film"
    : "taken";
};

const shotSeconds = (frames: number, fps: { readonly num: number; readonly den: number }) =>
  Math.max(0.01, Math.round(secondsAt(fps, frames) * 100) / 100);

const produceOf = (item: Item, production: string) => {
  const entry = item.doc.feedback.find((feedback) => feedback.id === production);
  const creative = entry?.creative;

  if (entry === undefined)
    return Result.fail(invalid(`Unknown production request: ${production}.`));

  if (creative === undefined || creative.kind !== "produce")
    return Result.fail(invalid(`Feedback ${production} is not a production request.`));

  return Result.succeed({ entry, creative });
};

const readFilm = Effect.fnUntraced(function* (id: string, request: FilmRowRequest) {
  const item = yield* getItem(id);
  const owner = ownerOf(item);
  yield* checkOwner(request.ifMatch, owner);
  const latest = yield* liveComposition(item);
  const revision = Option.isSome(latest) ? latest.value.revision : NO_REVISION;

  if (revision !== request.revision) return yield* staleRevision("film", revision);
  yield* checkMatch(request.ifMatch, "film", owner, revision);

  if (Option.isNone(latest)) return yield* invalid("Save composition.json first.");
  const production = yield* Effect.fromResult(produceOf(item, request.production));

  return { item, owner, doc: latest.value, production };
});

type Stills = Effect.Success<ReturnType<typeof stageSceneStills>>;

const placeRow = Effect.fnUntraced(function* (
  id: string,
  request: FilmRowRequest,
  staged: Option.Option<Stills>,
) {
  const { item, owner, doc, production } = yield* readFilm(id, request);
  const read = yield* loadPlanning(item);
  yield* checkMatch(request.ifMatch, "planning", owner, read.revision);
  const { book } = read;
  const current = rowState(book, request.row.id);

  if (current === "film") return read;

  if (current === "taken") return yield* rowTaken();

  if (Option.isNone(staged)) return yield* changed();
  const plan = yield* makeConcept(request, doc, production.creative.plan, staged.value.stills);
  const parentBase = production.creative.base;

  const parent =
    parentBase !== undefined && book.versions.some((version) => version.id === parentBase)
      ? parentBase
      : undefined;

  const version: PlanVersion = {
    id: yield* newUuid,
    feedbackId: production.entry.id,
    index: 0,
    at: yield* nowIso,
    ...(parent !== undefined && { parent }),
    manual: true,
    origin: "film",
    value: { kind: "board", plan },
  };

  const versions = [...book.versions, version];

  const ops: ReadonlyArray<CanvasOp> = [
    { op: "add", item: { kind: "row", ...request.row, version: version.id } },
    ...(request.moves ?? []).map((move): CanvasOp => ({
      op: "move",
      id: move.id,
      x: move.x,
      y: move.y,
    })),
  ];

  const placed = applyCanvasOps(canvasOf(book), ops, versions, (book.revision ?? 0) + 1);

  if (Result.isFailure(placed))
    return yield* placed.failure.conflict
      ? new Conflict({ message: placed.failure.message })
      : invalid(placed.failure.message);

  return yield* commitPlanning(
    item,
    { ...book, versions, canvas: placed.success },
    staged.value.publish,
  );
});

/**
 * Make a throwaway storyboard row from the current film: one cut per scene, its still taken at the
 * requested frame and pinned, in one planning write unless that row already exists from a film.
 * The plan afterwards and the token of its bytes on disk.
 */
export const deriveFilmRowWithRevision = Effect.fn("filmRow.derive")(function* (
  id: string,
  request: FilmRowRequest,
) {
  const { item, doc } = yield* readFilm(id, request);
  const { film } = doc;

  const tracks = timeline(film);

  if (request.shots.length !== tracks.length)
    return yield* invalid("Give one cut for every scene of the video, in film order.");

  for (const [index, entry] of request.shots.entries()) {
    const track = tracks[index]!;

    if (entry.scene !== track.scene.id)
      return yield* invalid(`Point cut ${index + 1} at scene ${track.scene.id}, in film order.`);

    if (entry.frame < track.from || entry.frame >= track.until)
      return yield* invalid(
        `Frame ${entry.frame} of scene ${entry.scene} is outside its frames in the film (${track.from}–${track.until - 1}).`,
      );
  }

  const state = rowState(yield* readPlanning(item), request.row.id);

  if (state === "taken") return yield* rowTaken();

  const staged =
    state === "film"
      ? Option.none<Stills>()
      : Option.some(yield* stageSceneStills(item, doc, request.shots));

  return yield* withFilmLock(item, withPlanningWrite(id, placeRow(id, request, staged), "item"));
}, Effect.scoped);

const makeConcept = Effect.fnUntraced(function* (
  request: FilmRowRequest,
  doc: LiveComposition,
  production: Concept | undefined,
  stills: readonly SceneStill[],
) {
  const { film } = doc;
  const tracks = timeline(film);
  const planShots = production?.shots ?? [];

  const shots = yield* Effect.forEach(
    request.shots,
    Effect.fnUntraced(function* (entry, index) {
      const scene = tracks[index]!.scene;
      const still = stills[index]!;

      const styled =
        entry.artworkFrom === undefined
          ? undefined
          : planShots.find((shot) => shot.id === entry.artworkFrom)?.frame;

      const digest = yield* sceneDigest(scene);
      const { scene: _scene, frame: _frame, artworkFrom: _artworkFrom, ...content } = entry;

      return {
        ...content,
        id: scene.id,
        seconds: shotSeconds(scene.frames, film.fps),
        ...(styled !== undefined && { frame: styled }),
        still: {
          ...still,
          scene: scene.id,
          revision: doc.revision,
          digest,
          time: secondsAt(film.fps, entry.frame),
        },
      };
    }),
  );

  return yield* Schema.decodeEffect(Concept)({
    title: request.title,
    why: request.why,
    shots,
  }).pipe(
    Effect.mapError((error) =>
      invalid("Cannot make a storyboard row from the video. " + error.message),
    ),
  );
});

export const deriveFilmRow = Effect.fn("filmRow.deriveBook")(function* (
  id: string,
  request: FilmRowRequest,
) {
  return (yield* deriveFilmRowWithRevision(id, request)).book;
});
