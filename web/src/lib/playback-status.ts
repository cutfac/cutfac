import type { FrameRate } from "../../../src/core/composition.ts";
import type { RateStatus } from "./playback-protocol.ts";

interface Entry {
  status: RateStatus;
  fps: number | null;
  rateKnown: boolean;
  probeFilm: FrameRate | undefined;
}

export class SourceStatuses {
  readonly #entries = new Map<string, Entry>();

  status(url: string): RateStatus | undefined {
    return this.#entries.get(url)?.status;
  }

  fps(url: string): number | null {
    return this.#entries.get(url)?.fps ?? null;
  }

  rateKnown(url: string): boolean {
    return this.#entries.get(url)?.rateKnown ?? false;
  }

  has(url: string): boolean {
    return this.#entries.has(url);
  }

  beginProbe(url: string, film: FrameRate) {
    if (this.#entries.has(url)) return;
    this.#entries.set(url, { status: "pending", fps: null, rateKnown: false, probeFilm: film });
  }

  takeProbeFilm(url: string): FrameRate | undefined {
    const entry = this.#entries.get(url);

    if (entry === undefined) return undefined;
    const film = entry.probeFilm;

    entry.probeFilm = undefined;

    return film;
  }

  openedOk(url: string, bound: boolean) {
    if (!bound) return;
    const entry = this.#entries.get(url);

    if (entry === undefined) {
      this.#entries.set(url, {
        status: "ok",
        fps: null,
        rateKnown: false,
        probeFilm: undefined,
      });

      return;
    }

    if (entry.status !== "unsupported" && entry.status !== "failed") entry.status = "ok";
    entry.probeFilm = undefined;
  }

  rate(url: string, fps: number | null) {
    const entry = this.#entries.get(url);

    if (entry === undefined) {
      this.#entries.set(url, { status: "ok", fps, rateKnown: true, probeFilm: undefined });

      return;
    }

    if (fps !== null || entry.fps === null) entry.fps = fps;
    entry.rateKnown = true;

    if (entry.status === "pending") entry.status = "ok";
  }

  unsupported(url: string) {
    this.#entries.set(url, {
      status: "unsupported",
      fps: null,
      rateKnown: false,
      probeFilm: undefined,
    });
  }

  failed(url: string) {
    this.#entries.set(url, { status: "failed", fps: null, rateKnown: false, probeFilm: undefined });
  }

  orphan(url: string, live: boolean): boolean {
    if (live) return false;
    const entry = this.#entries.get(url);

    if (entry === undefined) return false;

    const orphaned = entry.status === "pending" || (entry.status === "ok" && !entry.rateKnown);

    if (!orphaned) return false;
    this.#entries.delete(url);

    return true;
  }

  drop(url: string, live: boolean) {
    this.orphan(url, live);
  }

  retry() {
    for (const [url, entry] of this.#entries) {
      if (entry.status === "failed" || entry.status === "pending" || !entry.rateKnown)
        if (entry.status !== "unsupported") this.#entries.delete(url);
    }
  }

  clear() {
    this.#entries.clear();
  }
}
