import { sceneUsesGpuFeatures, type FrameRate, type Shot } from "../../../src/core/composition.ts";
import { playbackUrl } from "../api/client.ts";
import type { LiveFilm } from "./composition-clip.ts";
import { playbackBudget, type Lease, type PlaybackRole } from "./playback-budget.ts";
import {
  exactFrameCurrent,
  exactTarget,
  frameMicros,
  sameFrameRate,
  usesExactPlayback,
  type ExactResult,
  type ExactShot,
} from "./playback-frames.ts";
import { PlaybackDeadline } from "./playback-release.ts";
import { SourceStatuses } from "./playback-status.ts";
import { Stream } from "./playback-stream.ts";
import { SourceTable } from "./playback-table.ts";
import { isPacketSource } from "./video-admission.ts";

interface Channel {
  readonly stream: Stream;
  readonly lease: Lease<PlaybackRole>;
  readonly deadline: PlaybackDeadline;
  checkRate: boolean;
}

const STANDBY_OPEN_MS = 10_000;

const PRIME_MS = 1500;

const playing = new Set<Stream>();

const missing: ExactResult = { frame: undefined, final: false };

function crossedGap(stream: Stream, time: number) {
  const gap = stream.ring.gapMicros;

  return gap !== undefined && frameMicros(time) + 1 >= gap;
}

function picture(stream: Stream, time: number): ExactResult {
  const frame = stream.ring.at(time);

  if (!frame) return missing;

  const final = !crossedGap(stream, time) && (stream.eof || stream.ring.ahead(time));

  return exactFrameCurrent(frame.timestamp, time, final) ? { frame, final } : missing;
}

/** Borrow for a synchronous draw only. The playing stream retains ownership. */
export function sharedPicture(url: string, time: number): VideoFrame | undefined {
  if (!playing.size || !Number.isFinite(time)) return undefined;
  const absolute = URL.parse(playbackUrl(url), location.href)?.href;

  if (!absolute) return undefined;

  for (const stream of playing) {
    if (stream.url !== absolute || stream.failed) continue;
    const { frame } = picture(stream, time);

    if (frame) return frame;
  }

  return undefined;
}

export class ExactPlayback {
  readonly #statuses = new SourceStatuses();
  readonly #broken = new Set<string>();
  readonly #skipWarmup = new Set<string>();
  readonly #table = new SourceTable();
  readonly #channels = new Set<Channel>();
  readonly #slots = { 0: { url: "", key: "", target: 0 }, 1: { url: "", key: "", target: 0 } };

  #limited = false;

  constructor(
    private readonly role: "primary" | "comparison" = "primary",
    private readonly linked = false,
  ) {}

  get limited() {
    return this.#limited;
  }

  get decoding() {
    return !!this.#find(this.role);
  }

  #find(role: PlaybackRole, url?: string) {
    for (const channel of this.#channels) {
      if (channel.lease.role === role && (url === undefined || channel.stream.url === url))
        return channel;
    }

    return undefined;
  }

  #live(url: string) {
    for (const { stream } of this.#channels) {
      if (stream.url === url && !stream.failed) return true;
    }

    return false;
  }

  #drop(channel: Channel) {
    if (!this.#channels.delete(channel)) return;
    const { stream, lease, deadline } = channel;
    const { url } = stream;
    deadline.cancel();
    playing.delete(stream);
    stream.dispose();
    lease.release();

    if (url !== undefined) this.#statuses.drop(url, this.#live(url));
  }

  #failed(channel: Channel) {
    const { url, key } = channel.stream;
    this.#drop(channel);

    if (url !== undefined) this.#reject(channel.lease.role, url, key);
  }

  #reject(role: PlaybackRole, url: string, key?: string) {
    if (role === "prime" || role === "standby" || role === "probe") {
      this.#skipWarmup.add(url);

      return;
    }

    if (key !== undefined) this.#broken.add(key);

    if (this.#statuses.status(url) !== "unsupported" && !this.#live(url))
      this.#statuses.failed(url);
  }

  #expire(channel: Channel) {
    const { stream } = channel;

    if (channel.lease.role === "prime") return this.#drop(channel);

    if (stream.last !== undefined && picture(stream, stream.last).frame) return;

    if (stream.key === undefined && stream.url && this.#statuses.rateKnown(stream.url))
      this.#drop(channel);
    else this.#failed(channel);
  }

  #open(url: string, film: FrameRate, role: PlaybackRole): Channel | undefined {
    const lease = playbackBudget.reserve(role, () => this.#drop(channel));

    if (!lease) {
      if (role === "comparison") this.#limited = true;

      return undefined;
    }

    let stream: Stream;

    try {
      stream = new Stream();
    } catch {
      lease.release();
      this.#reject(role, url);

      return undefined;
    }

    const channel: Channel = {
      stream,
      lease,
      deadline: new PlaybackDeadline(() => this.#expire(channel)),
      checkRate: false,
    };

    this.#channels.add(channel);
    stream.onOpened = (result) => {
      if (result === "failed") return this.#failed(channel);

      if (result === "unsupported") {
        this.#statuses.unsupported(url);

        for (const item of this.#channels) if (item.stream.url === url) this.#drop(item);

        return;
      }

      if (lease.role === "standby") channel.deadline.cancel();
      else this.#skipWarmup.delete(url);
      this.#statuses.openedOk(url, lease.role !== "probe");
    };

    stream.onRate = (fps) => {
      const source = this.#statuses.takeProbeFilm(url);
      this.#statuses.rate(url, fps);

      if (lease.role === "prime" && channel.checkRate && (fps === null || sameFrameRate(fps, film)))
        return this.#drop(channel);

      if (lease.role === "probe" && (!source || fps === null || sameFrameRate(fps, source)))
        this.#drop(channel);
    };

    stream.onFailed = () => this.#failed(channel);

    if (role === "probe") this.#statuses.beginProbe(url, film);
    const known = this.#statuses.rateKnown(url);
    channel.deadline.arm(role === "standby" ? STANDBY_OPEN_MS : undefined);
    stream.open(url, film.num / film.den, !known, known ? this.#statuses.fps(url) : null);

    return stream.failed ? undefined : channel;
  }

  #mode(url: string, shot: Shot, film: FrameRate): "native" | "probe" | "exact" {
    const video = shot.scene.video;
    const status = this.#statuses.status(url);

    if (!video || status === "unsupported" || status === "failed") return "native";

    if (!("VideoDecoder" in globalThis) || !("Worker" in globalThis) || !isPacketSource(url))
      return "native";

    if (this.linked || /\.(?:mov|webm)$/i.test(video.src) || sceneUsesGpuFeatures(shot.scene))
      return "exact";

    if (usesExactPlayback(video.speed, film, status ?? "pending", this.#statuses.fps(url)))
      return "exact";

    return this.role === "primary" && !this.#statuses.rateKnown(url) && !this.#skipWarmup.has(url)
      ? "probe"
      : "native";
  }

  prime(doc: LiveFilm, shot: Shot, frame: number, fps: FrameRate): void {
    if (this.role !== "primary" || this.#find("primary")) return;
    const old = this.#find("prime");
    const cached = this.#table.shot(doc, shot);
    const video = shot.scene.video;
    const mode = cached?.url ? this.#mode(cached.url, shot, fps) : "native";

    if (
      !video ||
      !cached?.url ||
      mode === "native" ||
      this.#broken.has(cached.key) ||
      this.#skipWarmup.has(cached.url)
    ) {
      if (old) this.#drop(old);

      return;
    }

    const { url, key } = cached;
    const target = exactTarget(fps, video, frame);
    const channel = this.#find("prime", url) ?? this.#open(url, fps, "prime");

    if (!channel) return;
    const { stream, deadline } = channel;
    channel.checkRate = mode === "probe";

    if (stream.key === key && stream.last === target) return;
    stream.key = key;
    stream.seek(target);
    deadline.cancel();
    deadline.arm(PRIME_MS);
  }

  #admit(request: ExactShot, film: FrameRate, role: Exclude<PlaybackRole, "probe" | "prime">) {
    const { url, key, target } = request;
    let channel = this.#find(role);
    const ready = role === "standby" ? undefined : this.#find("standby", url);

    if (ready?.stream.key === key) {
      if (channel) this.#drop(channel);
      channel = ready;
    } else if (channel && channel.stream.url !== url) {
      this.#drop(channel);
      channel = undefined;
    }

    if (role === "primary") channel ??= this.#find("prime", url);
    channel ??= this.#find("probe", url) ?? this.#open(url, film, role);

    if (!channel) return false;

    if (channel.lease.role !== role) {
      channel.deadline.cancel();

      if (role === "standby") channel.deadline.arm(STANDBY_OPEN_MS);
    }

    channel.lease.role = role;
    const { stream } = channel;

    if (stream.key !== key || stream.action(request) === "restart") {
      stream.key = key;
      stream.seek(target);

      if (role !== "standby") channel.deadline.arm();
    } else stream.advance(target);

    if (stream.failed) return false;
    stream.ring.trim(target);

    if (role !== "standby") playing.add(stream);

    return true;
  }

  shot(
    doc: LiveFilm,
    shot: Shot,
    frame: number,
    filmFps: FrameRate,
    slot: 0 | 1 = 0,
  ): ExactShot | undefined {
    this.#limited = false;

    if (slot === 1 && this.role === "comparison") return undefined;
    const video = shot.scene.video;
    const cached = this.#table.shot(doc, shot);
    const mode = cached?.url ? this.#mode(cached.url, shot, filmFps) : "native";

    if (slot === 0) {
      const warm = this.#find("prime");

      if (warm && (warm.stream.url !== cached?.url || mode === "native")) this.#drop(warm);
    }

    if (!video || !cached?.url || mode === "native" || this.#broken.has(cached.key))
      return undefined;

    if (slot === 1 && this.#skipWarmup.has(cached.url)) return undefined;

    if (mode === "probe") {
      if (!this.#live(cached.url)) this.#open(cached.url, filmFps, "probe");

      return undefined;
    }

    if (slot === 1 && this.#find(this.role, cached.url)?.stream.key === cached.key)
      return undefined;
    const request = this.#slots[slot];
    request.url = cached.url;
    request.key = cached.key;
    request.target = exactTarget(filmFps, video, frame);

    return this.#admit(request, filmFps, slot === 0 ? this.role : "standby") ? request : undefined;
  }

  sync(active: ExactShot | undefined, next: ExactShot | undefined): ExactResult {
    if (!next && this.role === "primary") {
      const standby = this.#find("standby");

      if (standby) this.#drop(standby);
    }

    const channel = this.#find(this.role);

    if (!channel) return missing;

    if (!active) {
      this.#drop(channel);

      return missing;
    }

    const { stream, deadline } = channel;

    if (stream.key !== active.key || stream.url !== active.url) return missing;
    const result = picture(stream, active.target);

    if (result.frame) deadline.cancel();
    else {
      if (crossedGap(stream, active.target)) stream.seek(active.target);
      deadline.arm();
    }

    return result;
  }

  idle() {
    for (const channel of this.#channels) if (channel.lease.role !== "prime") this.#drop(channel);
  }

  retry() {
    for (const channel of this.#channels) this.#drop(channel);
    this.#broken.clear();
    this.#skipWarmup.clear();
    this.#statuses.retry();
  }

  reset() {
    for (const channel of this.#channels) this.#drop(channel);
    this.#statuses.clear();
    this.#broken.clear();
    this.#skipWarmup.clear();
    this.#table.clear();
  }

  dispose() {
    this.reset();
  }
}
