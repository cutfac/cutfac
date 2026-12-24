import { sceneUsesGpuFeatures, type FrameRate, type Shot } from "../../../src/core/composition.ts";
import type { LiveFilm } from "./composition-clip.ts";
import {
  exactFrameCurrent,
  exactTarget,
  frameMicros,
  sameFrameRate,
  usesExactPlayback,
  type ExactResult,
  type ExactShot,
} from "./playback-frames.ts";
import type { OpenResult } from "./playback-protocol.ts";
import { PauseRelease } from "./playback-release.ts";
import { SourceStatuses } from "./playback-status.ts";
import { Stream } from "./playback-stream.ts";
import { SourceTable } from "./playback-table.ts";

interface ShotSlot {
  url: string;
  key: string;
  target: number;
}

export class ExactPlayback {
  readonly #statuses = new SourceStatuses();
  readonly #probes = new Map<string, Stream>();
  readonly #broken = new Set<string>();
  readonly #table = new SourceTable();
  readonly #slots: readonly [ShotSlot, ShotSlot] = [
    { url: "", key: "", target: 0 },
    { url: "", key: "", target: 0 },
  ];
  #active: Stream | undefined;
  #standby: Stream | undefined;
  #spare: Stream | undefined;
  #filmRate = 30;
  readonly #pauseRelease = new PauseRelease(() => {
    if (this.#active !== undefined && !this.#active.failed) this.#active.release();

    if (this.#standby !== undefined && !this.#standby.failed) this.#standby.release();
  });

  constructor() {
    this.#spare = this.#create();
  }

  #decodable(url: string): boolean {
    return (
      "VideoDecoder" in globalThis && "Worker" in globalThis && /\.(mp4|m4v)(?:\?|$)/i.test(url)
    );
  }

  #live(url: string): boolean {
    const probe = this.#probes.get(url);

    if (probe !== undefined && !probe.failed) return true;

    if (this.#active !== undefined && !this.#active.failed && this.#active.url === url) return true;

    return this.#standby !== undefined && !this.#standby.failed && this.#standby.url === url;
  }

  #create(): Stream | undefined {
    try {
      const stream = new Stream();
      stream.onOpened = (result) => this.#opened(stream, result);
      stream.onRate = (fps) => this.#rated(stream, fps);
      stream.onFailed = () => this.#failed(stream);

      return stream;
    } catch {
      return undefined;
    }
  }

  #ensureSpare() {
    if (this.#spare === undefined) this.#spare = this.#create();
  }

  #takeSpare() {
    const spare = this.#spare;

    this.#spare = undefined;

    return spare;
  }

  #ensureProbe(url: string, filmFps: FrameRate) {
    if (this.#statuses.has(url)) return;

    if (!this.#decodable(url)) {
      this.#statuses.unsupported(url);

      return;
    }

    const stream = this.#takeSpare() ?? this.#create();

    if (stream === undefined) {
      this.#statuses.failed(url);

      return;
    }

    this.#statuses.beginProbe(url, filmFps);
    this.#probes.set(url, stream);
    stream.open(url, filmFps.num / filmFps.den, true, null);
  }

  #forgetProbe(url: string, stream: Stream) {
    if (this.#probes.get(url) === stream) this.#probes.delete(url);
  }

  #opened(stream: Stream, result: OpenResult) {
    const url = stream.url;

    if (url === undefined) {
      stream.dispose();

      return;
    }

    if (result === "ok") {
      this.#statuses.openedOk(url, stream.key !== undefined || this.#probes.get(url) !== stream);

      return;
    }

    this.#forgetProbe(url, stream);

    if (result === "unsupported") {
      this.#statuses.unsupported(url);
      this.#drop(stream);

      return;
    }

    if (stream.key !== undefined) this.#broken.add(stream.key);
    this.#drop(stream);

    if (this.#statuses.status(url) !== "unsupported" && !this.#live(url))
      this.#statuses.failed(url);
  }

  #rated(stream: Stream, fps: number | null) {
    const url = stream.url;

    if (url === undefined) return;
    const film = this.#statuses.takeProbeFilm(url);

    this.#statuses.rate(url, fps);

    if (stream.key !== undefined || this.#probes.get(url) !== stream) return;
    const needed = fps !== null && film !== undefined && !sameFrameRate(fps, film);

    if (!needed) {
      this.#probes.delete(url);
      this.#recycle(stream);
    }
  }

  #failed(stream: Stream) {
    if (stream === this.#spare) {
      this.#spare = undefined;
      stream.dispose();

      return;
    }

    const url = stream.url;

    if (url === undefined) {
      stream.dispose();

      return;
    }

    this.#forgetProbe(url, stream);

    if (this.#statuses.status(url) !== "unsupported" && !this.#live(url))
      this.#statuses.failed(url);

    if (stream.key !== undefined) this.#broken.add(stream.key);
    this.#drop(stream);
  }

  #drop(stream: Stream) {
    if (this.#active === stream) this.#active = undefined;

    if (this.#standby === stream) this.#standby = undefined;
    const url = stream.url;

    stream.dispose();

    if (url !== undefined) this.#statuses.drop(url, this.#live(url));
  }

  #recycle(stream: Stream) {
    if (this.#spare === undefined && stream.recycle()) {
      this.#spare = stream;

      return;
    }

    this.#drop(stream);
  }

  #bind(url: string, key: string): Stream | undefined {
    let stream = this.#probes.get(url);

    if (stream !== undefined) {
      this.#probes.delete(url);
    } else {
      stream = this.#takeSpare() ?? this.#create();

      if (stream === undefined) {
        this.#statuses.failed(url);

        return undefined;
      }

      const known = this.#statuses.rateKnown(url);

      stream.open(url, this.#filmRate, !known, known ? this.#statuses.fps(url) : null);
    }

    stream.key = key;

    return stream;
  }

  #eligible(url: string, shot: Shot, filmFps: FrameRate): boolean {
    let status = this.#statuses.status(url);

    if (status === "unsupported" || status === "failed") return false;

    const waiting = status === "pending" || (status === "ok" && !this.#statuses.rateKnown(url));

    if (waiting && !this.#live(url)) {
      this.#statuses.orphan(url, false);
      status = undefined;
    }

    const speed = shot.scene.video?.speed;

    // The media element's drawable picture can lead or trail the GPU scene clock even at 1×.
    if ((speed ?? 1) !== 1 || (sceneUsesGpuFeatures(shot.scene) && this.#decodable(url)))
      return true;

    if (status === "ok" && this.#statuses.rateKnown(url)) {
      const exact = usesExactPlayback(speed, filmFps, status, this.#statuses.fps(url));

      if (!exact) {
        const probe = this.#probes.get(url);

        if (probe !== undefined) {
          this.#probes.delete(url);
          this.#recycle(probe);
        }
      }

      return exact;
    }

    if (status !== undefined || this.#live(url)) return false;

    this.#ensureProbe(url, filmFps);

    return false;
  }

  shot(
    doc: LiveFilm,
    shot: Shot,
    frame: number,
    filmFps: FrameRate,
    slot: 0 | 1 = 0,
  ): ExactShot | undefined {
    const video = shot.scene.video;
    const cached = this.#table.shot(doc, shot);

    if (video === undefined || cached === undefined || cached.url === undefined) return undefined;
    this.#pauseRelease.cancel();
    this.#filmRate = filmFps.num / filmFps.den;

    if (!this.#eligible(cached.url, shot, filmFps)) return undefined;

    if (this.#broken.has(cached.key)) return undefined;
    const spec = this.#slots[slot];

    spec.url = cached.url;
    spec.key = cached.key;
    spec.target = exactTarget(filmFps, video, frame);

    return spec;
  }

  sync(active: ExactShot | undefined, next: ExactShot | undefined): ExactResult {
    this.#pauseRelease.cancel();

    if (active === undefined) {
      if (this.#active !== undefined) this.#drop(this.#active);
    } else {
      const old = this.#active;
      const standby = this.#standby;
      let stream: Stream | undefined;
      let fresh = false;

      if (
        standby !== undefined &&
        !standby.failed &&
        standby.url === active.url &&
        standby.key === active.key
      ) {
        this.#standby = undefined;
        stream = standby;

        if (old !== undefined && old !== standby) {
          if (!old.failed) {
            old.key = undefined;
            this.#standby = old;
          } else this.#drop(old);
        }
      } else if (old !== undefined && !old.failed && old.url === active.url) {
        stream = old;

        if (old.key !== active.key) {
          old.key = active.key;
          fresh = true;
        }
      } else {
        if (old !== undefined) this.#drop(old);
        stream = this.#bind(active.url, active.key);
        fresh = true;
      }

      this.#active = stream;

      if (stream === undefined) return this.#finish(next);

      if (stream.released) fresh = true;

      if (fresh) stream.seek(active.target);

      if (stream.failed) return this.#finish(next);

      if (stream.action(active) === "restart") stream.seek(active.target);
      else stream.advance(active.target);

      stream.ring.trim(active.target);
      const frame = stream.ring.at(active.target);
      const final = frame !== undefined && (stream.eof || stream.ring.ahead(active.target));

      const current =
        frame !== undefined &&
        exactFrameCurrent(frame.timestamp / 1_000_000, active.target, final, stream.fps);

      const gap = stream.ring.gapMicros;

      if (!current && gap !== undefined && frameMicros(active.target) >= gap - 1) {
        stream.seek(active.target);
        this.#prepareStandby(next);

        return { frame: undefined, final: false };
      }

      this.#prepareStandby(next);

      return { frame: current ? frame : undefined, final: final && current };
    }

    return this.#finish(next);
  }

  #finish(next: ExactShot | undefined): ExactResult {
    this.#prepareStandby(next);

    return { frame: undefined, final: false };
  }

  #prepareStandby(next: ExactShot | undefined) {
    const standby = this.#standby;

    if (next === undefined) {
      if (standby !== undefined) this.#drop(standby);

      return;
    }

    if (standby !== undefined && !standby.failed && standby.url === next.url) {
      if (standby.released || standby.key !== next.key) {
        standby.key = next.key;
        standby.seek(next.target);

        return;
      }

      if (standby.last !== next.target || standby.suspended) {
        if (standby.action(next) === "restart") standby.seek(next.target);
        else standby.advance(next.target);
      }

      standby.ring.trim(next.target);

      return;
    }

    if (standby !== undefined) this.#drop(standby);

    if (
      this.#active !== undefined &&
      this.#active.url === next.url &&
      this.#active.key === next.key
    )
      return;

    const stream = this.#bind(next.url, next.key);

    if (stream === undefined) return;
    this.#standby = stream;
    stream.seek(next.target);
  }

  idle() {
    if (this.#active !== undefined && !this.#active.failed) this.#active.pause();

    if (this.#standby !== undefined && !this.#standby.failed) this.#standby.pause();

    if (this.#probes.size > 0) {
      for (const [url, probe] of this.#probes) {
        this.#probes.delete(url);
        this.#drop(probe);
      }
    }

    if (this.#active === undefined && this.#standby === undefined) this.#ensureSpare();

    const active = this.#active;

    const standby = this.#standby;

    this.#pauseRelease.arm(
      (active !== undefined && !active.failed && !active.released) ||
        (standby !== undefined && !standby.failed && !standby.released),
    );
  }

  retry() {
    this.#pauseRelease.cancel();
    this.#broken.clear();

    for (const [url, probe] of this.#probes) {
      this.#probes.delete(url);
      probe.dispose();
    }

    if (this.#active !== undefined) this.#drop(this.#active);

    if (this.#standby !== undefined) this.#drop(this.#standby);
    this.#statuses.retry();
    this.#ensureSpare();
  }

  reset() {
    this.#pauseRelease.cancel();
    this.#clearStreams();
    this.#statuses.clear();
    this.#broken.clear();
    this.#table.clear();
    this.#ensureSpare();
  }

  dispose() {
    this.#pauseRelease.cancel();
    this.#clearStreams();
    this.#spare?.dispose();
    this.#spare = undefined;
    this.#statuses.clear();
    this.#broken.clear();
    this.#table.clear();
  }

  #clearStreams() {
    for (const probe of this.#probes.values()) probe.dispose();

    this.#probes.clear();

    if (this.#active !== undefined) this.#active.dispose();

    if (this.#standby !== undefined) this.#standby.dispose();

    this.#active = undefined;
    this.#standby = undefined;
  }
}
