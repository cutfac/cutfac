import { Option, Schema } from "effect";

export const SceneSpecs = Schema.Array(
  Schema.Struct({
    title: Schema.NonEmptyString.check(Schema.isMaxLength(120)),
    duration: Schema.Finite.check(Schema.isGreaterThan(0)),
  }),
).check(Schema.isMinLength(2), Schema.isMaxLength(32));

export type SceneSpecs = typeof SceneSpecs.Type;

export const SceneBatch = Schema.String.check(Schema.isPattern(/^[a-f0-9]{8}$/));

export const SceneProgress = Schema.Struct({
  index: Schema.Int,
  total: Schema.Int,
  batch: SceneBatch,
});

export const SceneTrack = Schema.Struct({
  parent: Schema.String,
  batch: SceneBatch,
  output: Schema.String,
  master: Schema.optional(Schema.Finite),
  active: Schema.Boolean,
  joined: Schema.Boolean,
  rendering: Schema.Boolean,
  busy: Schema.Boolean,
  conflict: Schema.Boolean,
  scenes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      start: Schema.Finite,
      duration: Schema.Finite,
      version: Schema.optional(Schema.Finite),
      changed: Schema.Boolean,
      busy: Schema.Boolean,
      asking: Schema.Boolean,
    }),
  ),
});

export type SceneTrack = typeof SceneTrack.Type;

export const SCENE_FILE = "clip.mp4";

export const SCENE_ROOT = "edits/scenes";

export const sceneId = (parent: string, batch: string, number: number) =>
  `${parent}/${SCENE_ROOT}/${batch}/${number}`;

export function sceneAddress(id: string) {
  const [, parent, batch, number] =
    /^(.+)\/edits\/scenes\/([a-f0-9]{8})\/([1-9]\d?)$/.exec(id) ?? [];

  return parent !== undefined && batch !== undefined && number !== undefined
    ? Option.some({ parent, batch, number: Number(number) })
    : Option.none();
}

export const videoId = (id: string) =>
  Option.match(sceneAddress(id), { onNone: () => id, onSome: ({ parent }) => parent });
