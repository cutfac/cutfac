import { expect, spyOn, test } from "bun:test";

import type { SeekRequest } from "../web/src/lib/frame-seeker.ts";
import type { PlaybackRequest } from "../web/src/lib/playback-protocol.ts";
import { decoders, stage } from "./previewMediaSupport.ts";

const BLACK = -1;

interface Look {
  readonly format: VideoPixelFormat;
  readonly timestamp: number;
  readonly shows: () => number | undefined;
}

function platform(copyable: boolean) {
  class Canvas {
    shown: number | undefined;

    constructor(
      public width: number,
      public height: number,
    ) {}

    // The stage records what a drawn source shows by its timestamp.
    get timestamp() {
      return this.shown;
    }

    getContext() {
      return {
        setTransform() {},
        drawImage: (source: Partial<Look>) => {
          this.shown = source.shows ? source.shows() : source.timestamp;
        },
      };
    }
  }

  class Frame implements Look {
    readonly codedWidth = 3840;
    readonly codedHeight = 2160;
    readonly displayWidth = 3840;
    readonly displayHeight = 2160;
    readonly duration = null;
    readonly format: VideoPixelFormat;
    readonly timestamp: number;
    readonly shows: () => number | undefined;
    closed = false;

    constructor(source: Canvas | Look | { pts: number }, init?: { timestamp: number }) {
      if (source instanceof Canvas) {
        if (!copyable) throw new TypeError("canvas sources are unsupported");
        const { shown } = source;
        this.format = "RGBX";
        this.timestamp = init?.timestamp ?? 0;
        this.shows = () => shown;
      } else if ("shows" in source) {
        ({ format: this.format, timestamp: this.timestamp, shows: this.shows } = source);
      } else {
        const { pts } = source;
        this.format = "I420";
        this.timestamp = pts;
        this.shows = () => pts;
      }
    }

    clone() {
      return new Frame(this);
    }

    close() {
      this.closed = true;
    }
  }

  return { Canvas, Frame };
}

function install({ Canvas, Frame }: ReturnType<typeof platform>) {
  const globals = { VideoFrame: Frame, OffscreenCanvas: Canvas };
  const before = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);

  return () => {
    for (const key of Object.keys(globals)) {
      const descriptor = before[key];

      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

async function pausedPlayback(format: VideoPixelFormat, copyable: boolean) {
  const fakes = platform(copyable);
  const { streams, Decoder } = decoders();
  const workers: DecoderWorker[] = [];

  class DecoderWorker extends Decoder {
    readonly seeks: number[] = [];

    constructor() {
      super();
      workers.push(this);
    }

    override postMessage(request: PlaybackRequest | SeekRequest) {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker takes no origin
      super.postMessage(request);

      if (request.type === "seek") this.seeks.push(request.time);
    }

    send(pts: number) {
      // Chromium blanks a frame drawn on a worker canvas, and its clones, once that worker stops.
      const shows = () => (format.startsWith("RGB") && this.closed ? BLACK : pts);
      const frame = new fakes.Frame({ format, timestamp: pts, shows });
      this.dispatchEvent(
        new MessageEvent("message", { data: { type: "frame", serial: this.serial, frame } }),
      );
    }
  }

  using stack = new DisposableStack();
  const view = stack.use(await stage(undefined, DecoderWorker));
  const clock = stack.use(spyOn(performance, "now").mockReturnValue(0));
  stack.defer(install(fakes));
  const playback = () => workers.filter((worker) => streams.includes(worker));

  view.player.play();
  expect(playback()).toHaveLength(1);
  playback()[0]!.send(33_333);
  clock.mockReturnValue(1000 / 30);
  view.flush();
  expect(view.drawn.at(-1)).toBe(33_333);
  const start = view.drawn.length;
  const born = workers.length;
  view.player.pause();
  const owned = stack.move();

  return {
    ...view,
    seekers: () => workers.slice(born).filter((worker) => !streams.includes(worker)),
    paused: () => view.drawn.slice(start),
    [Symbol.dispose]: () => owned.dispose(),
  };
}

test.each([
  ["a rotated source's canvas", "RGBX", true],
  ["a decoder's", "I420", false],
] as const)(
  "pausing playback keeps showing %s picture after the playback worker stops",
  async (_, format, copyable) => {
    using view = await pausedPlayback(format, copyable);
    expect(view.paused()).toEqual([33_333]);
    expect(view.ack()).toBe(1);
  },
);

test("a rotated picture that can't be copied is sought again instead of painting black", async () => {
  using view = await pausedPlayback("RGBX", false);
  expect(view.paused()).not.toContain(BLACK);
  const [seeker] = view.seekers();
  expect(seeker?.seeks).toEqual([1 / 30]);
  seeker!.send(33_333);
  expect(view.paused()).toEqual([33_333]);
  expect(view.ack()).toBe(1);
});
