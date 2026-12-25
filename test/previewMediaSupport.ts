import type { LiveFilm } from "../web/src/lib/composition-clip.ts";
import type { SeekRequest } from "../web/src/lib/frame-seeker.ts";
import type { PlaybackRequest } from "../web/src/lib/playback-protocol.ts";

const fps = { num: 30, den: 1 };

export const doc: LiveFilm = {
  id: "demo",
  dir: "demo",
  revision: "one",
  changes: [],
  published: false,
  assets: { "clip.webm": "a" },
  film: {
    version: 1,
    output: "out.mp4",
    width: 3840,
    height: 2160,
    fps,
    scenes: [
      { id: "clip", frames: 90, background: "#000000", video: { src: "clip.webm" }, layers: [] },
    ],
  },
};

class Media extends EventTarget {
  paused = true;
  muted = false;
  volume = 1;
  playbackRate = 1;
  seeking = false;
  readyState = 2;
  currentTime = 0;
  duration = 3;
  src = "";
  currentSrc = "";
  videoWidth = 3840;
  videoHeight = 2160;
  codedWidth?: number;
  pts = 0;
  frameDuration: number | null = null;
  play() {
    this.paused = false;

    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  removeAttribute() {
    this.src = "";
  }
  load() {
    this.currentSrc = this.src;
    this.dispatchEvent(new Event("loadeddata"));
  }
}

class Picture {
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly timestamp: number;
  readonly duration: number | null;
  closed = false;
  constructor(
    video: Pick<Media, "pts"> & {
      frameDuration?: number | null;
      videoWidth?: number;
      videoHeight?: number;
      codedWidth?: number;
    },
  ) {
    this.codedWidth = video.codedWidth ?? video.videoWidth ?? 3840;
    this.codedHeight = video.videoHeight ?? 2160;
    this.displayWidth = video.videoWidth ?? 3840;
    this.displayHeight = video.videoHeight ?? 2160;
    this.timestamp = video.pts;
    this.duration = video.frameDuration ?? null;
  }
  close() {
    this.closed = true;
  }
}

export async function stage(budget?: number, worker?: new () => EventTarget, film: LiveFilm = doc) {
  const media: Media[] = [];
  const frames: FrameRequestCallback[] = [];

  const stubs = {
    ...(worker && { Worker: worker, VideoDecoder: {} }),
    location: { search: "", href: "https://preview.test/" },
    document: {
      createElement: () => {
        const el = new Media();
        media.push(el);

        return el;
      },
    },
    HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
    VideoFrame: Picture,
    devicePixelRatio: 1,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
    cancelAnimationFrame: () => {},
  };

  const before = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, stubs);
  const { CompositionPreview } = await import("../web/src/lib/composition-preview.ts");
  const { Player } = await import("../web/src/lib/player.ts");
  const { paintedFrame } = await import("../web/src/lib/frame-paint.ts");
  const drawn: number[] = [];

  const context = {
    setTransform() {},
    fillRect() {},
    drawImage(source: Media | Picture) {
      drawn.push(source instanceof Media ? source.pts : source.timestamp);
    },
  };

  // SAFETY: only the preview's 2D drawing boundary is needed here.
  const canvas = { clientWidth: 3840 } as HTMLCanvasElement;
  Object.assign(canvas, { getContext: () => context });
  const player = new Player();
  const errors: string[] = [];

  const warn = (failed: boolean, reason?: string) => {
    if (failed) errors.push(reason ?? "unknown");
  };

  const preview = new CompositionPreview(canvas, player, warn, budget);
  preview.update(film);
  const source = film.film.scenes.find((scene) => scene.video)?.video?.src;
  const video = media.find((el) => source !== undefined && el.src.includes(source))!;
  video.load();

  return {
    preview,
    player,
    video,
    media,
    errors,
    drawn,
    flush() {
      for (const callback of frames.splice(0)) callback(performance.now());
    },
    ack: () => paintedFrame(player)?.index,
    [Symbol.dispose]() {
      preview.dispose();

      for (const key of Object.keys(stubs)) {
        const descriptor = before[key];

        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

export function decoders() {
  const streams: Decoder[] = [];

  class Decoder extends EventTarget {
    closed = false;
    opened = 0;
    url = "";
    serial = 0;
    time = 0;
    seeked = false;
    last = Number.NEGATIVE_INFINITY;

    postMessage(request: PlaybackRequest | SeekRequest) {
      if (request.type === "open" && "filmFps" in request) {
        this.opened = request.serial;
        this.url = request.url;
        this.seeked = false;
        this.last = Number.NEGATIVE_INFINITY;
        streams.push(this);
      } else if (request.type === "seek") {
        this.serial = request.serial;
        this.time = request.time;
        this.seeked = true;
        this.last = Number.NEGATIVE_INFINITY;
      } else if (request.type === "target") {
        if (!this.seeked) throw new Error("decoder target before an explicit seek");

        if (request.serial === this.serial) this.time = request.time;
      }
    }

    picture(pts: number) {
      if (!this.seeked) throw new Error("decoder picture before an explicit seek");

      if (pts < this.last) throw new Error("decoder PTS moved backward without a new seek");
      this.last = pts;
      const frame = new Picture({ pts });
      const data = { type: "frame", serial: this.serial, frame };
      this.dispatchEvent(new MessageEvent("message", { data }));

      return frame;
    }

    terminate() {
      this.closed = true;
    }
  }

  return {
    streams,
    Decoder,
    pane: (film: LiveFilm = doc) => stage(16 * 1024 * 1024, Decoder, film),
  };
}
