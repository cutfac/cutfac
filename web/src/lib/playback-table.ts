import type { Shot } from "../../../src/core/composition.ts";
import { playbackUrl } from "../api/client.ts";
import { sourceUrl, type LiveFilm } from "./composition-clip.ts";
import { exactShotKey } from "./playback-frames.ts";

export interface ShotCache {
  readonly url: string | undefined;
  readonly key: string;
}

export class SourceTable {
  readonly #normalized = new Map<string, string | null>();
  #shots = new WeakMap<Shot, ShotCache>();

  normalize(url: string): string | undefined {
    const cached = this.#normalized.get(url);

    if (cached !== undefined) return cached ?? undefined;

    let value: string | null = null;

    try {
      value = new URL(url, location.href).href;
    } catch {
      value = null;
    }

    this.#normalized.set(url, value);

    return value ?? undefined;
  }

  shot(doc: LiveFilm, shot: Shot): ShotCache | undefined {
    const video = shot.scene.video;

    if (video === undefined) return undefined;
    let cached = this.#shots.get(shot);

    if (cached === undefined) {
      cached = {
        url: this.normalize(playbackUrl(sourceUrl(doc, video.src))),
        key: exactShotKey(shot.scene.id, shot.from, video),
      };
      this.#shots.set(shot, cached);
    }

    return cached;
  }

  clear() {
    this.#normalized.clear();
    this.#shots = new WeakMap();
  }
}
