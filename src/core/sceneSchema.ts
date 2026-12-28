import { Option, Schema } from "effect";

export const SceneSpecs = Schema.Array(
  Schema.Struct({
    title: Schema.NonEmptyString.check(Schema.isMaxLength(120)),
    duration: Schema.Finite.check(Schema.isGreaterThan(0)),
  }),
).check(Schema.isMinLength(2), Schema.isMaxLength(32));

export const SCENE_HINT =
  "For independent shots, pass scenes (2–32 titles and durations in seconds) in playback order and output as the final MP4 name. In your renderer loop over JSON.parse(process.env.CUTFAC_SCENES), the remaining shots with index (1-based), title, start and duration in seconds, and absolute output. Write each shot as a standalone MP4 with matching H.264 and AAC settings. After closing each file print 'CutfacScene ' plus its index on a flushed stdout line. Cutfac makes each shot editable and joins them. Omit scenes for whole-video commands or individual clip edits.";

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
