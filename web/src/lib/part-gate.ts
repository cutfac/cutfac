import { Struct } from "effect";

import { videoId } from "../../../src/core/sceneSchema.ts";
import { liveTakes } from "../../../src/core/variantTakes.ts";
import type { ItemDetail } from "../api.ts";
import type { Messages } from "../i18n/index.ts";

export interface SelectionFilm {
  output: string | undefined;
  editing: boolean;
  preview: boolean;
  planning: boolean;
}

export function partGate({
  item,
  film,
  revision,
  off,
}: {
  item: ItemDetail;
  film: SelectionFilm | undefined;
  revision: string | undefined;
  off: Messages["pointers"]["gripOff"];
}): { reason: string } | { revision: string } {
  if (item.id !== videoId(item.id)) return { reason: off.noFilm };

  if (film?.preview) return { reason: off.preview };

  if (!film?.output || film.planning) return { reason: off.noFilm };

  if (!revision || film.editing) return { reason: off.unsaved };

  const source = {
    ...item,
    media: item.media.map((file) => Struct.omit(file, ["aspect"])),
    docs: Object.keys(item.docs),
  };

  return liveTakes(source, film.output).has(film.output) ? { reason: off.variants } : { revision };
}
