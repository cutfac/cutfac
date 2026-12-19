import { Effect, Schema } from "effect";

import { Scene } from "./compositionScene.ts";
import { sha256 } from "./crypto.ts";
import { canonicalJson } from "./json.ts";

const encodeScene = Schema.encodeEffect(Schema.toCodecJson(Scene));

const encodeText = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

/** SHA-256 of a scene's canonical JSON, so the same scene always digests the same. */
export const sceneDigest = Effect.fn("scene.digest")(function* (scene: Scene) {
  const json = yield* encodeScene(scene).pipe(Effect.orDie);
  const text = yield* encodeText(canonicalJson(json)).pipe(Effect.orDie);

  return yield* sha256(text);
});
