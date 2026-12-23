import { Option } from "effect";

import type { Shot } from "../../../../src/core/storyboard.ts";
import { messages } from "../../i18n/index.ts";

export function hasIncompatibleArtwork(cuts: readonly { readonly shot: Shot }[]) {
  const sizes = new Set(
    cuts.flatMap(({ shot }) => (shot.frame ? [`${shot.frame.width}x${shot.frame.height}`] : [])),
  );

  return sizes.size > 1;
}

const maxArtworkAssets = 128;

export type ArtworkIssue = "dimensions" | "assets";

export function artworkIssue(
  cuts: readonly { readonly shot: Shot }[],
): Option.Option<ArtworkIssue> {
  if (hasIncompatibleArtwork(cuts)) return Option.some("dimensions");

  const assets = new Set(
    cuts.flatMap(({ shot }) => shot.frame?.layers.map((layer) => layer.src) ?? []),
  );

  return assets.size > maxArtworkAssets ? Option.some("assets") : Option.none();
}

export function artworkMessage(issue: ArtworkIssue) {
  const select = messages().canvasSelect;

  return issue === "dimensions" ? select.incompatibleArtwork : select.tooManyArtworkAssets;
}
