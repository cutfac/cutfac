import { Effect, Schema } from "effect";

import { clipSpan } from "./clipSlice.ts";
import { Composition, type Visual } from "./composition.ts";
import {
  assetFile,
  checkSource,
  discardSource,
  publishSource,
  stageSource,
  type FilmFolder,
  type StagedSource,
} from "./compositionRevision.ts";
import { Conflict, InvalidRequest } from "./errors.ts";
import { extension, mediaOptions, probeStreams } from "./media.ts";
import type { Concept, Shot, StoryboardEdit } from "./storyboard.ts";
import { artworkFolder, type FrameProposal, StyleFrame } from "./styleFrame.ts";
import { Workspace } from "./workspace.ts";

const invalid = (message: string) => new InvalidRequest({ message });

function imagesOf(plan: Concept) {
  return new Set(plan.shots.flatMap((s) => s.frame?.layers.map((l) => l.src) ?? []));
}

const checkImage = Effect.fn("styleFrame.checkImage")(function* (item: FilmFolder, src: string) {
  const ws = yield* Workspace;
  const file = item.dir + "/" + src;

  const digest = yield* ws
    .digest(file)
    .pipe(
      Effect.mapError(() =>
        invalid("Missing storyboard image " + src + ". Restore it or regenerate the shot."),
      ),
    );

  if (assetFile(digest, src) !== src)
    return yield* new Conflict({
      message: "Storyboard image changed. Restore the approved image or make a new style frame.",
    });
});

export const checkArtwork = Effect.fn("styleFrame.checkArtwork")(function* (
  item: FilmFolder,
  plan: Concept,
) {
  yield* Effect.forEach(imagesOf(plan), (src) => checkImage(item, src), {
    concurrency: 3,
    discard: true,
  });
});

/** New artwork as it was probed: the file's identity then and its content digest. */
export interface CheckedImage {
  readonly stamp: string;
  readonly digest: string;
}

export type CheckedArtwork = ReadonlyMap<string, CheckedImage>;

const probeImage = Effect.fn("styleFrame.probeImage")(function* (item: FilmFolder, src: string) {
  const ws = yield* Workspace;
  const file = item.dir + "/" + src;

  const stamp = yield* ws
    .identity(file)
    .pipe(Effect.mapError(() => invalid("Missing artwork image " + src)));

  const info = yield* probeStreams(yield* ws.regularFile(file), mediaOptions).pipe(
    Effect.mapError(() => invalid("Use a readable PNG, JPEG or WebP image for " + src)),
  );

  const [image, ...other] = info.streams ?? [];
  const codec = extension(src).replace(/^jpe?g$/u, "mjpeg");

  if (
    image?.width === undefined ||
    image.width <= 0 ||
    image.height === undefined ||
    image.height <= 0 ||
    image.codec_name !== codec ||
    other.length > 0 ||
    image.width * image.height > 4096 * 4096
  )
    return yield* invalid(
      "Provide a still image whose format matches its extension, up to 16 megapixels: " + src,
    );

  const { digest } = yield* checkSource(item, src, stamp);

  return { stamp, digest } satisfies CheckedImage;
});

const recallImage = (checked: CheckedArtwork, src: string) => {
  const image = checked.get(src);

  return image === undefined
    ? Effect.fail(new Conflict({ message: `${src} changed. Read the film and try again.` }))
    : Effect.succeed(image);
};

const paintBoard = Effect.fn("styleFrame.paintBoard")(function* <E, R>(
  item: FilmFolder,
  requestId: string,
  edit: StoryboardEdit,
  frames: readonly FrameProposal[],
  keepImage: (src: string) => Effect.Effect<CheckedImage, E, R>,
) {
  const { plan, selected } = edit;
  const numbers = new Set(frames.map((f) => f.number));

  if (
    edit.styleFrames !== true ||
    frames.length !== selected.length ||
    selected.some((n) => !numbers.has(n))
  )
    return yield* invalid(
      "Supply one style frame for each selected shot, with its original number.",
    );
  const folder = artworkFolder(requestId) + "/";
  const allowed = imagesOf(plan);
  const sources = new Set(frames.flatMap((frame) => frame.layers.map((l) => l.src)));

  if (sources.size > 128)
    return yield* invalid("Share artwork between shots. A film accepts at most 128 assets.");

  const added = yield* Effect.forEach(
    sources,
    Effect.fnUntraced(function* (src) {
      if (allowed.has(src)) {
        yield* checkImage(item, src);

        return [];
      }

      if (!src.startsWith(folder))
        return yield* invalid("Put new artwork in " + folder + " and use item-relative paths.");

      return [[src, yield* keepImage(src)] as const];
    }),
    { concurrency: 3 },
  );

  const artwork: CheckedArtwork = new Map(added.flat());

  const pathOf = (src: string) => {
    const image = artwork.get(src);

    return image === undefined ? src : assetFile(image.digest, src);
  };

  const shots = [...plan.shots];

  for (const { number, visual, layers, ...canvas } of frames) {
    const before = shots[number - 1]!;
    const { still: _still, ...kept } = before;

    const frame = yield* Schema.decodeEffect(StyleFrame)({
      ...canvas,
      layers: layers.map((l) => ({
        kind: "image",
        id: l.id,
        src: pathOf(l.src),
        x: l.x ?? canvas.width / 2,
        y: l.y ?? canvas.height / 2,
        width: l.width ?? canvas.width,
        height: l.height ?? canvas.height,
      })),
    }).pipe(
      Effect.mapError((error) =>
        invalid("Invalid style frame for shot " + number + ". " + error.message),
      ),
    );

    shots[number - 1] = { ...kept, frame, ...(visual && { visual }) };
  }

  const result = { ...plan, shots };
  const size = frames[0]!;

  if (
    shots.some((s) => s.frame && (s.frame.width !== size.width || s.frame.height !== size.height))
  )
    return yield* invalid("Use one canvas size across all storyboard images.");

  if (imagesOf(result).size > 128)
    return yield* invalid("Share artwork between shots. A film accepts at most 128 assets.");

  return { plan: result, artwork };
});

/** Check the style frames and probe their new artwork, pinning nothing. */
export const checkBoard = (
  item: FilmFolder,
  requestId: string,
  edit: StoryboardEdit,
  frames: readonly FrameProposal[],
) => paintBoard(item, requestId, edit, frames, (src) => probeImage(item, src));

/** Lay out the board with the artwork checkBoard probed, without probing it again. */
export const colorBoard = (
  item: FilmFolder,
  requestId: string,
  edit: StoryboardEdit,
  frames: readonly FrameProposal[],
  checked: CheckedArtwork,
) => paintBoard(item, requestId, edit, frames, (src) => recallImage(checked, src));

/**
 * Copy the probed artwork aside, each only if it still has the digest it was probed with. The copies
 * are removed when the scope closes unless publishArtwork has moved them into place.
 */
export const stageArtwork = (item: FilmFolder, artwork: CheckedArtwork) =>
  Effect.forEach(
    artwork,
    ([src, image]) =>
      Effect.acquireRelease(
        stageSource(item, src, image.stamp, {
          expected: image.digest,
          missing: invalid("Missing artwork image " + src),
        }),
        discardSource,
      ),
    { concurrency: 3 },
  );

export const publishArtwork = (staged: readonly StagedSource[]) =>
  Effect.forEach(staged, publishSource, { discard: true });

function withArtwork(layers: readonly Visual[], frame: StyleFrame) {
  const ids = new Set(frame.layers.map((l) => l.id));
  const supplied = layers.filter((l) => ids.has(l.id));

  if (
    supplied.length === 0 &&
    !layers.some((l) => l.kind === "image" && frame.layers.some((a) => a.src === l.src))
  )
    return [...frame.layers, ...layers];

  if (
    supplied.length !== frame.layers.length ||
    supplied.some(
      (l, i) =>
        l.kind !== "image" || l.id !== frame.layers[i]!.id || l.src !== frame.layers[i]!.src,
    )
  )
    return;

  return layers;
}

export type ArtworkMatch = "clip" | "scene";

export function resizedArtwork(film: Composition, plan: Concept, match: ArtworkMatch = "clip") {
  return plan.shots.flatMap(({ id, frame }) => {
    if (id === undefined || frame === undefined) return [];

    const pieces = film.scenes.filter((s) =>
      match === "scene" ? s.id === id : clipSpan(s).id === id,
    );

    return frame.layers.flatMap((layer) => {
      for (const scene of pieces) {
        const actual = scene.layers.find((l) => l.id === layer.id);

        if (
          actual?.kind !== "image" ||
          (actual.width === layer.width && actual.height === layer.height)
        )
          continue;

        return [
          {
            shot: id,
            layer: layer.id,
            planned: [layer.width, layer.height],
            actual: [actual.width, actual.height],
          },
        ];
      }

      return [];
    });
  });
}

export const applyArtwork = Effect.fn("styleFrame.applyArtwork")(function* (
  item: FilmFolder,
  film: Composition,
  plan: Concept,
  match: ArtworkMatch = "clip",
) {
  const painted = plan.shots.filter(
    (s): s is Shot & { frame: StyleFrame } => s.frame !== undefined,
  );

  if (painted.length === 0) return film;
  yield* checkArtwork(item, plan);
  const scenes = [...film.scenes];

  for (const shot of painted) {
    const frame = shot.frame;

    if (film.width !== frame.width || film.height !== frame.height)
      return yield* invalid(
        "Use the storyboard canvas size " + frame.width + " × " + frame.height + ".",
      );

    const pieces = film.scenes.flatMap((scene, index) =>
      (match === "scene" ? scene.id === shot.id : clipSpan(scene).id === shot.id) ? [index] : [],
    );

    if (pieces.length === 0)
      return yield* invalid("Keep the approved storyboard shot ID " + shot.id + " in the film.");

    for (const index of pieces) {
      const scene = scenes[index]!;
      const layers = withArtwork(scene.layers, frame);

      if (layers === undefined)
        return yield* invalid(
          "Use the approved image layers in order with their original IDs and paths, or omit them all to insert them automatically in shot " +
            shot.id +
            ".",
        );
      scenes[index] = { ...scene, background: frame.background, layers };
    }
  }

  return yield* Schema.decodeEffect(Composition)({ ...film, scenes }).pipe(
    Effect.mapError((error) =>
      invalid("Cannot place storyboard images in the film. " + error.message),
    ),
  );
});
