import { Crypto, Effect, Schema } from "effect";
import { Hex } from "effect/encoding";

import { Composition, defineVideo, type FrameRange, type Scene } from "../src/core/composition.ts";
import { Workspace } from "../src/core/workspace.ts";
import { failure } from "./render-parity-error.ts";

export const id = "milestone";

export const output = "milestone.mp4";

export const clip = { from: 360, until: 450 };

export const still = { from: 405, until: 406 };

export const region = { x: 234 / 384, y: 38 / 216, w: 96 / 384, h: 56 / 216, at: 13.5135 };

export const editRequest = "Change the marked box color only. Save three takes for comparison.";

export const exportRequest = "Export the chosen live revision as the full MP4 and verify it.";

export const colors = [
  { label: "Orchid", color: "#ed1fe7" },
  { label: "Lime", color: "#12ef44" },
  { label: "Sky", color: "#24b5fc" },
] as const;

export const choice = colors[1];

export const baseColor = "#ff8314";

export const sameFilm = Schema.toEquivalence(Composition);

export const rangeOutput = (revision: string, range: FrameRange) =>
  `review/ranges/${revision}-${range.from}-${range.until}.mp4`;

export const recolor = (scene: Scene, color: string): Scene => ({
  ...scene,
  layers: scene.layers.map((l) => (l.kind === "box" && l.id === "marker" ? { ...l, color } : l)),
});

export const draft = (film: Composition, color = baseColor) =>
  defineVideo({
    ...film,
    scenes: film.scenes.map((scene, index): Scene => {
      // Keep one uncached shot outside the selection for the requested final export.
      if (index === 8) return { ...scene, blur: { radius: 1 } };

      if (index !== 4) return scene;

      return {
        ...scene,
        layers: [
          { kind: "box", id: "back", color: "#ff1030", x: 90, y: 126, width: 148, height: 148 },
          ...(film.scenes[5]?.layers.filter((l) => l.kind === "scene3d") ?? []),
          { kind: "box", id: "front", color: "#ffef08", x: 90, y: 126, width: 108, height: 12 },
          ...recolor(scene, color).layers,
        ],
      };
    }),
  });

export const digest = Effect.fn("milestone5.digest")(function* (file: string) {
  const ws = yield* Workspace;
  const crypto = yield* Crypto.Crypto;
  const { size } = yield* ws.stat(file);

  if (size < 1 || size > 32 * 1024 * 1024) return yield* failure("Unexpected fixture size");
  const data = yield* ws.peekBytes(yield* ws.regularFile(file), size + 1);

  if (data.length !== size) return yield* failure("Incomplete fixture read");

  return Hex.encode(yield* crypto.digest("SHA-256", data));
});

export const publication = Effect.fn("milestone5.publication")(function* (dir: string) {
  const ws = yield* Workspace;
  const file = `${dir}/${output}`;
  const latest = `${dir}/history/compositions/latest.json`;

  return {
    digest: yield* digest(file),
    mtime: (yield* ws.stat(file)).mtime,
    snapshot: yield* digest(latest),
  };
});

export const unchanged = Effect.fn("milestone5.unchanged")(function* (
  dir: string,
  prior: Effect.Success<ReturnType<typeof publication>>,
) {
  const now = yield* publication(dir);

  if (prior.digest !== now.digest || prior.mtime !== now.mtime || prior.snapshot !== now.snapshot)
    return yield* failure("A review or failed render changed the master or publication snapshot");
});

export const Measurement = Schema.Struct({
  elapsed: Schema.Int,
  encoded: Schema.Int,
  reused: Schema.Int,
  mixed: Schema.Boolean,
  output: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  digest: Schema.NonEmptyString,
});

export type Measurement = typeof Measurement.Type;

export const Evidence = Schema.fromJsonString(
  Schema.Struct({ frame: Measurement, takes: Schema.Array(Measurement) }),
);

export const Deliverable = Schema.fromJsonString(Measurement);

export const Stage = Schema.Literals([
  "MCP connection",
  "read selection",
  "desktop authorization",
  "marked attachments",
  "guard checks",
  "failed range",
  "patch",
  "save variant",
  "render frame",
  "render clip",
  "publish",
  "review media",
  "verify item",
  "resolve",
]);
