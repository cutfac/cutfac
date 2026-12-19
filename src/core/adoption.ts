import { Effect, Option, Schema } from "effect";

import type {
  AdoptionBlock,
  AdoptionCut,
  AdoptionPreview,
  AdoptionPreviewRequest,
} from "./adoptionSchema.ts";
import { clipSpan } from "./clipSlice.ts";
import { secondsAt, timeline, type Composition, type TimelineFrame } from "./composition.ts";
import { currentRevision } from "./compositionRevision.ts";
import { audio, Scene } from "./compositionScene.ts";
import type { CreativeRequest } from "./creative.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { getItem, type Item } from "./items.ts";
import type { PlanVersion, Planning } from "./planning.ts";
import { readPlanning } from "./planningFile.ts";
import { sceneDigest } from "./sceneDigest.ts";
import type { Concept } from "./storyboard.ts";

export const ADOPTION_CHANGED = "The video changed since you checked. Check the cuts again.";

export function adoptedPlan(
  creative: Pick<CreativeRequest, "plan" | "adopt">,
): Option.Option<Concept> {
  const { plan } = creative;

  if (plan === undefined) return Option.none();

  if (creative.adopt === undefined) return Option.some(plan);

  const picked = new Set(creative.adopt.shots);

  return Option.some({
    ...plan,
    shots: plan.shots.filter((shot) => shot.id !== undefined && picked.has(shot.id)),
  });
}

const sameScene = Schema.toEquivalence(Scene);

const sameMusic = Schema.toEquivalence(Schema.UndefinedOr(audio));

const sameFormat = (composed: Composition, live: Composition) =>
  composed.width === live.width &&
  composed.height === live.height &&
  composed.fps.num === live.fps.num &&
  composed.fps.den === live.fps.den;

function sceneRuns(ids: readonly string[]) {
  const runs: Array<{ start: string; end: string; prefix?: string; next: number }> = [];

  for (const id of ids) {
    const match = /^(.*?)(\d+)$/u.exec(id);
    const prefix = match?.[1];
    const number = match === null ? 0 : Number(match[2]);
    const run = runs.at(-1);

    if (prefix !== undefined && run?.prefix === prefix && run.next === number) {
      run.end = id;
      run.next = number + 1;
      continue;
    }

    runs.push({
      start: id,
      end: id,
      ...(prefix !== undefined && { prefix }),
      next: prefix === undefined ? 0 : number + 1,
    });
  }

  return runs
    .map((run) => (run.start === run.end ? run.start : `${run.start}–${run.end}`))
    .join(", ");
}

export const checkAdoptedFilm = Effect.fn("adoption.checkFilm")(function* (
  live: Composition,
  composed: Composition,
  shots: readonly string[],
) {
  const adopted = new Set(shots);

  const sameIds =
    composed.scenes.length === live.scenes.length &&
    composed.scenes.every((scene, index) => scene.id === live.scenes[index]?.id);

  const keptScenes =
    sameIds &&
    live.scenes.every(
      (scene, index) => adopted.has(scene.id) || sameScene(scene, composed.scenes[index]!),
    );

  if (sameFormat(composed, live) && sameIds && keptScenes && sameMusic(composed.music, live.music))
    return;

  const kept = live.scenes.filter((scene) => !adopted.has(scene.id)).map((scene) => scene.id);

  const keep =
    kept.length === 0
      ? "Keep the music exactly as it is."
      : `Keep scenes ${sceneRuns(kept)} and the music exactly as they are.`;

  return yield* new InvalidRequest({
    message: `This request applies only cuts ${shots.join(", ")}. ${keep}`,
  });
});

interface CutNumber {
  readonly number: number;
  readonly seconds: number;
}

const shotNumbers = (plan: Concept) => {
  const numbers = new Map<string, CutNumber>();

  plan.shots.forEach((shot, index) => {
    if (shot.id !== undefined && !numbers.has(shot.id))
      numbers.set(shot.id, { number: index + 1, seconds: shot.seconds });
  });

  return numbers;
};

interface PlacedCut extends CutNumber {
  readonly shot: string;
  readonly scene: number;
  readonly first: number;
  readonly from: TimelineFrame;
  readonly until: TimelineFrame;
}

function cutPlaces(
  film: Composition,
  numbers: ReadonlyMap<string, CutNumber>,
  shots: readonly string[],
) {
  const entries = timeline(film);
  const cuts: PlacedCut[] = [];
  const blocked: AdoptionBlock[] = [];

  shots.forEach((shot, order) => {
    const wanted = numbers.get(shot) ?? { number: order + 1, seconds: 0 };
    const found = entries.findIndex((entry) => entry.scene.id === shot);

    if (found < 0) {
      blocked.push({ shot, number: wanted.number, reason: "missing" });

      return;
    }

    const scene = entries[found]!;
    const clip = clipSpan(scene.scene).id;

    const shared = entries.some(
      (other) =>
        other.scene.id !== scene.scene.id &&
        clipSpan(other.scene).id === clip &&
        !numbers.has(other.scene.id),
    );

    if (shared) {
      blocked.push({ shot, number: wanted.number, reason: "pieces" });

      return;
    }

    cuts.push({
      shot,
      number: wanted.number,
      seconds: wanted.seconds,
      scene: found + 1,
      first: found,
      from: scene.from,
      until: scene.until,
    });
  });

  return { cuts, blocked };
}

function chainPlans(book: Planning, start: PlanVersion, active?: Concept) {
  const plans: Concept[] = [];
  const seen = new Set<string>();
  let current: PlanVersion | undefined = start;
  let override = active;

  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);

    if (current.value.kind === "board") plans.push(override ?? current.value.plan);
    override = undefined;

    const parent: string | undefined = current.parent;

    current = parent === undefined ? undefined : book.versions.find((entry) => entry.id === parent);
  }

  return plans;
}

function stillDigest(plans: readonly Concept[], shotId: string) {
  for (const plan of plans) {
    const shot = plan.shots.find((entry) => entry.id === shotId);

    if (shot?.still !== undefined) return Option.some(shot.still.digest);
  }

  return Option.none<string>();
}

const describeBlock = (block: AdoptionBlock) =>
  `cut ${block.number} (${block.shot}, ${block.reason === "missing" ? "not in the film" : "in pieces"})`;

export const previewAdoption = Effect.fn("adoption.preview")(function* (
  id: string,
  request: AdoptionPreviewRequest,
) {
  const item = yield* getItem(id);
  const book = yield* readPlanning(item);
  const version = book.versions.find((entry) => entry.id === request.base);

  if (version === undefined || version.value.kind !== "board")
    return yield* new InvalidRequest({
      message: `There is no storyboard version ${request.base} for these cuts.`,
    });

  const plan = request.plan ?? version.value.plan;
  const numbers = shotNumbers(plan);
  const unknown = request.shots.filter((shot) => !numbers.has(shot));

  if (unknown.length > 0)
    return yield* new InvalidRequest({
      message: `This storyboard has no cuts ${unknown.join(", ")}.`,
    });

  const live = yield* currentRevision(item);

  if (Option.isNone(live))
    return yield* new InvalidRequest({ message: "This item has no video to apply cuts to." });

  const film = live.value.film;
  const entries = timeline(film);
  const placed = cutPlaces(film, numbers, request.shots);
  const changes = new Map<number, number>();

  for (const cut of placed.cuts) {
    const frames = cut.until - cut.from;
    const change = Math.round((cut.seconds * film.fps.num) / film.fps.den) - frames;

    changes.set(cut.first, change);
  }

  const shiftFrames = [...changes.values()].reduce((sum, change) => sum + change, 0);
  const shift = (shiftFrames * film.fps.den) / film.fps.num;
  const adoptedScenes = new Set(placed.cuts.map((cut) => cut.shot));
  const moved: number[] = [];
  let cumulative = 0;

  for (let index = 0; index < entries.length; index++) {
    const scene = entries[index]!.scene;

    if (!adoptedScenes.has(scene.id) && cumulative !== 0) moved.push(index + 1);
    cumulative += changes.get(index) ?? 0;
  }

  const plans = chainPlans(book, version, request.plan);
  const touched: string[] = [];

  for (const cut of placed.cuts) {
    const recorded = stillDigest(plans, cut.shot);

    if (Option.isNone(recorded)) continue;
    const scene = entries.find((entry) => entry.scene.id === cut.shot)?.scene;

    if (scene === undefined || (yield* sceneDigest(scene)) !== recorded.value)
      touched.push(cut.shot);
  }

  const replaced = new Set(placed.cuts.map((cut) => cut.shot));

  const sound =
    film.music !== undefined ||
    film.scenes.some(
      (scene) =>
        !replaced.has(scene.id) &&
        (scene.audio !== undefined || scene.clipAudio !== undefined || scene.video !== undefined),
    );

  const cuts: AdoptionCut[] = placed.cuts.map((cut) => ({
    shot: cut.shot,
    number: cut.number,
    scene: cut.scene,
    start: secondsAt(film.fps, cut.from),
    end: secondsAt(film.fps, cut.until),
    seconds: cut.seconds,
  }));

  const preview: AdoptionPreview = {
    revision: live.value.revision,
    cuts,
    blocked: placed.blocked,
    shift,
    moved,
    touched,
    sound,
  };

  return preview;
});

export const checkAdoptionCuts = Effect.fn("adoption.checkCuts")(function* (
  film: Composition,
  plan: Concept,
  shots: readonly string[],
) {
  const numbers = shotNumbers(plan);
  const unknown = shots.filter((shot) => !numbers.has(shot));

  if (unknown.length > 0)
    return yield* new InvalidRequest({
      message: `The production plan has no cuts ${unknown.join(", ")}.`,
    });

  const blocked = cutPlaces(film, numbers, shots).blocked;

  if (blocked.length > 0)
    return yield* new InvalidRequest({
      message: `Pick these cuts again: ${blocked.map(describeBlock).join(", ")}.`,
    });
});

export const checkAdoption = Effect.fn("adoption.check")(function* (
  item: Item,
  creative: CreativeRequest,
) {
  const adopt = creative.adopt;

  if (adopt === undefined) return;
  const live = yield* currentRevision(item);

  if (Option.isNone(live) || live.value.revision !== adopt.revision)
    return yield* new Conflict({ message: ADOPTION_CHANGED });

  const plan = creative.plan;

  if (plan === undefined)
    return yield* new InvalidRequest({ message: "Adopt cuts of the production plan." });

  yield* checkAdoptionCuts(live.value.film, plan, adopt.shots);
});
