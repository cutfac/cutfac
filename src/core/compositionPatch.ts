import { Effect, Schema } from "effect";

import {
  changedRanges,
  type Composition,
  FrameRange,
  Scene,
  timeline,
  totalFrames,
} from "./composition.ts";
import { InvalidRequest } from "./errors.ts";

export const ScenePatch = Schema.Struct({
  range: FrameRange,
  feedbackId: Schema.optionalKey(Schema.NonEmptyString),
  scenes: Schema.Array(Scene).check(Schema.isMinLength(1), Schema.isMaxLength(256)),
});

export type ScenePatch = typeof ScenePatch.Type;

export const patchScenes = Effect.fn("composition.patchScenes")(function* (
  original: Composition,
  { range, scenes }: ScenePatch,
) {
  if (range.until > totalFrames(original))
    return yield* new InvalidRequest({ message: "Select a range inside the film." });
  const shots = new Map(timeline(original).map((shot) => [shot.scene.id, shot]));
  const updates = new Map<string, Scene>();

  for (const scene of scenes) {
    const shot = shots.get(scene.id);

    if (shot === undefined || updates.has(scene.id))
      return yield* new InvalidRequest({
        message: `Use each existing scene ID once. Check ${scene.id}.`,
      });

    if (
      scene.clip?.id !== shot.scene.clip?.id ||
      scene.clip?.from !== shot.scene.clip?.from ||
      scene.clip?.until !== shot.scene.clip?.until
    )
      return yield* new InvalidRequest({
        message: "Keep the selected clip identity. Use a command to cut or retime clips.",
      });

    if (scene.frames !== shot.scene.frames)
      return yield* new InvalidRequest({
        message: `Keep the duration of ${scene.id}. Send a whole film to retime scenes.`,
      });

    if (shot.from >= range.until || shot.until <= range.from)
      return yield* new InvalidRequest({
        message: `Scene ${scene.id} is outside the selected interval.`,
      });
    updates.set(scene.id, scene);
  }

  const film = {
    ...original,
    scenes: original.scenes.map((scene) => updates.get(scene.id) ?? scene),
  };

  const changes = changedRanges(original, film);

  if (changes.some((span) => span.from < range.from || span.until > range.until))
    return yield* new InvalidRequest({
      message:
        "The patch changes frames outside the selected interval. Limit each layer to the selection.",
    });

  return { film, changes };
});
