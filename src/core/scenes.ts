import { Effect, Option, Schema } from "effect";

import { Conflict, InvalidRequest } from "./errors.ts";
import { recordMedia, versionOf } from "./historyMedia.ts";
import { sameContent } from "./historySchema.ts";
import { HISTORY_DIR, readHistory } from "./historyStore.ts";
import { emptyItemDoc, getItem, shortId, type Item } from "./items.ts";
import {
  SceneBatch,
  SCENE_FILE,
  SCENE_ROOT,
  sceneAddress,
  sceneId,
  SceneSpecs,
} from "./sceneSchema.ts";
import { ItemDoc } from "./schema.ts";
import { nowIso } from "./time.ts";
import { Workspace, type FileStat } from "./workspace.ts";

const Stamp = Schema.Struct({ size: Schema.Finite, mtime: Schema.Finite });

const Clip = Schema.Struct({
  ...Stamp.fields,
  duration: Schema.Finite,
  saved: Schema.optional(Schema.String),
});

const Output = Schema.String.check(Schema.isPattern(/^[^./\\\r\n][^/\\\r\n]*\.mp4$/i));

const decodeOutput = Schema.decodeUnknownOption(Output);

const Sequence = Schema.Struct({
  batch: SceneBatch,
  output: Output,
  shots: SceneSpecs,
  clips: Schema.Array(Clip),
  format: Schema.optional(Schema.String),
  master: Schema.optional(Stamp),
  joined: Schema.Boolean,
  assemblies: Schema.Record(Schema.String, Schema.Array(Clip)),
});

export type Sequence = typeof Sequence.Type;

export const sameFile = (a: FileStat | undefined, b: FileStat | undefined) =>
  a?.mtime === b?.mtime && a?.size === b?.size;

const current = (parent: Item) => `${parent.dir}/${SCENE_ROOT}/current.yaml`;

export const sceneDir = (parent: Item, plan: Sequence) =>
  `${parent.dir}/${SCENE_ROOT}/${plan.batch}`;

export const sceneFile = (parent: Item, plan: Sequence, number: number) =>
  `${sceneDir(parent, plan)}/${number}/${SCENE_FILE}`;

export const originalDir = (parent: Item, plan: Sequence, number: number) =>
  `${sceneDir(parent, plan)}/${number}/${HISTORY_DIR}`;

const SOURCE = "original.mp4";

export const originalFile = (parent: Item, plan: Sequence, number: number) =>
  `${originalDir(parent, plan, number)}/${SOURCE}`;

export const savedVersion = Effect.fn("scenes.savedVersion")(function* (
  item: Item,
  media: string,
  stat: FileStat | undefined,
) {
  const history = yield* readHistory(item);
  const head = history.heads[media];

  if (head === undefined || !sameFile(head, stat)) return Option.none<string>();
  const version = versionOf(history, head.version);

  if (version === undefined) return Option.none<string>();

  const first = history.versions.find(
    (v) => v.media === media && sameContent(history.versions, version, v),
  );

  return Option.some(first?.id ?? version.id);
});

export const clipUnchanged = Effect.fn("scenes.clipUnchanged")(function* (
  id: string,
  clip: typeof Clip.Type,
  stat: FileStat | undefined,
) {
  if (sameFile(clip, stat)) return true;

  if (clip.saved === undefined || clip.size !== stat?.size) return false;

  return Option.contains(yield* savedVersion(yield* getItem(id), SCENE_FILE, stat), clip.saved);
});

export const saveSequence = (parent: Item, plan: Sequence) =>
  Effect.flatMap(Workspace, (ws) =>
    ws.writeYaml(`${sceneDir(parent, plan)}/sequence.yaml`, Sequence, plan),
  );

export const activeBatch = Effect.fn("scenes.activeBatch")(function* (parent: Item) {
  const ws = yield* Workspace;

  if (!(yield* ws.exists(current(parent)))) return Option.none<string>();

  return Option.some(yield* ws.readYaml(current(parent), SceneBatch));
});

export const readSequence = Effect.fn("scenes.readSequence")(function* (
  parent: Item,
  batch: string,
) {
  const ws = yield* Workspace;

  const key = yield* Schema.decodeEffect(SceneBatch)(batch).pipe(
    Effect.mapError(() => new InvalidRequest({ message: "Invalid scene batch" })),
  );

  const plan = yield* ws.readYaml(`${parent.dir}/${SCENE_ROOT}/${key}/sequence.yaml`, Sequence);

  if (plan.batch !== key || plan.clips.length > plan.shots.length) {
    return yield* new InvalidRequest({ message: "Invalid scene sequence" });
  }

  const master = parent.media.find((media) => media.name === plan.output);

  if (plan.joined && master !== undefined && !sameFile(plan.master, master)) {
    const version = yield* savedVersion(parent, plan.output, master);
    const clips = Option.isSome(version) ? plan.assemblies[version.value] : undefined;

    if (clips?.length === plan.shots.length) return { ...plan, clips, master };
  }

  return plan;
});

export const sceneOwner = Effect.fn("scenes.owner")(function* (item: Item) {
  const address = sceneAddress(item.id);

  if (Option.isNone(address)) return item;
  const { parent, batch, number } = address.value;
  const owner = yield* getItem(parent);
  const plan = yield* readSequence(owner, batch);

  if (number > plan.clips.length)
    return yield* new InvalidRequest({ message: "Scene isn't ready" });

  return owner;
});

export const startSequence = Effect.fn("scenes.start")(function* (
  parent: Item,
  shots: SceneSpecs,
  output: string | undefined,
) {
  const ws = yield* Workspace;
  const prefix = `${parent.dir}/`;

  const file = decodeOutput(
    output !== undefined && output.startsWith(prefix) ? output.slice(prefix.length) : output,
  );

  if (Option.isSome(sceneAddress(parent.id)) || Option.isNone(file)) {
    return yield* new InvalidRequest({
      message: "Give the full video's MP4 file name in its item folder when rendering scenes.",
    });
  }

  const checked = yield* Schema.decodeEffect(SceneSpecs)(shots).pipe(
    Effect.mapError(
      () =>
        new InvalidRequest({
          message: "Provide 2–32 scenes with a title and positive duration in seconds.",
        }),
    ),
  );

  const active = yield* activeBatch(parent);

  if (Option.isSome(active)) {
    const earlier = yield* readSequence(parent, active.value);
    const outputNow = parent.media.find((m) => m.name === earlier.output);

    if (
      !earlier.joined &&
      earlier.output === file.value &&
      sameFile(earlier.master, outputNow) &&
      Schema.toEquivalence(SceneSpecs)(earlier.shots, checked)
    )
      return earlier;

    for (const [i, clip] of earlier.clips.entries()) {
      const stamp = yield* Effect.option(ws.stat(sceneFile(parent, earlier, i + 1)));
      const id = sceneId(parent.id, earlier.batch, i + 1);

      if (!(yield* clipUnchanged(id, clip, Option.getOrUndefined(stamp)))) {
        return yield* new Conflict({
          message:
            "There are unapplied scene edits. Finish the original sequence and apply them before starting another.",
        });
      }
    }
  }

  const batch = yield* shortId;

  const plan: Sequence = {
    batch,
    shots: checked,
    output: file.value,
    clips: [],
    joined: false,
    assemblies: {},
    master: parent.media.find((media) => media.name === file.value),
  };

  if (!(yield* ws.claimFolder(sceneDir(parent, plan)))) {
    return yield* new Conflict({
      message: "Could not reserve the scene folder. Retry the render.",
    });
  }

  yield* saveSequence(parent, plan);
  yield* ws.writeYaml(current(parent), SceneBatch, batch);

  return plan;
});

export const publishScene = Effect.fn("scenes.publish")(function* (
  parent: Item,
  plan: Sequence,
  { duration, format }: { duration: number; format: string },
) {
  const ws = yield* Workspace;
  const number = plan.clips.length + 1;
  const shot = plan.shots[number - 1];

  if (shot === undefined)
    return yield* new InvalidRequest({ message: "No more scenes to publish" });

  const path = sceneFile(parent, plan, number);
  const dir = `${sceneDir(parent, plan)}/${number}`;
  yield* ws.copy(originalFile(parent, plan, number), path);
  const start = plan.shots.slice(0, number - 1).reduce((sum, part) => sum + part.duration, 0);

  const doc: ItemDoc = {
    ...emptyItemDoc(shot.title, "drafting"),
    created: yield* nowIso,
    sources: parent.doc.sources,
    notes: `Scene ${number} of ${parent.doc.title} from ${start.toFixed(3)}s to ${(start + shot.duration).toFixed(3)}s in the original. Source folder ${parent.dir} is read-only. Use the current clip's local timing, including any trims, when making edits.`,
  };

  yield* ws.writeYaml(`${dir}/item.yaml`, ItemDoc, doc);
  const item = yield* getItem(sceneId(parent.id, plan.batch, number));
  yield* recordMedia(item, [{ media: SCENE_FILE, file: `${HISTORY_DIR}/${SOURCE}` }], {
    cause: "outside",
  });
  const stat = yield* ws.stat(path);
  const saved = Option.getOrUndefined(yield* savedVersion(item, SCENE_FILE, stat));
  const clip = { ...stat, duration, saved };
  const next = { ...plan, format, clips: [...plan.clips, clip] };

  yield* saveSequence(parent, next);

  return next;
});
