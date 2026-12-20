import {
  exactLeadSeconds,
  FramePrimer,
  type OpenResult,
  type PlaybackReply,
  type PlaybackRequest,
} from "./playback-protocol.ts";
import { VideoPackets } from "./video-packets.ts";

interface Task {
  readonly serial: number;
  readonly controller: AbortController;
  readonly signal: AbortSignal;
  target: number;
  wake: (() => void) | undefined;
  done: Promise<void>;
}

let packets: VideoPackets | undefined;

let openOk = false;

let suspended = false;

let filmFps = 30;

let fps: number | null = null;

let pending: { readonly serial: number; time: number } | undefined;

let active: Task | undefined;

function send(message: PlaybackReply) {
  postMessage(message);
}

function failed(serial: number) {
  send({ type: "failed", serial });
}

function clearPending() {
  pending = undefined;
}

function takePending() {
  const queued = pending;

  pending = undefined;

  return queued;
}

function stop() {
  const current = active;

  active = undefined;

  if (current !== undefined) {
    current.controller.abort();
    current.wake?.();
  }
}

function start(serial: number, time: number) {
  const previous = active;

  previous?.controller.abort();
  previous?.wake?.();

  const controller = new AbortController();

  const task: Task = {
    serial,
    controller,
    signal: controller.signal,
    target: time,
    wake: undefined,
    done: Promise.resolve(),
  };

  task.done = (previous?.done ?? Promise.resolve())
    .then(async () => {
      if (active !== task || controller.signal.aborted || !openOk) return;
      await run(task, time);
    })
    .catch(() => {
      if (active === task && !controller.signal.aborted) failed(serial);
    });

  active = task;
}

async function run(task: Task, from: number) {
  const source = packets;

  if (!source) return;

  const { signal } = task;
  const primer = new FramePrimer<VideoFrame>(Math.floor(from * 1_000_000) + 1);

  const post = (frame: VideoFrame) =>
    postMessage({ type: "frame", serial: task.serial, frame } satisfies PlaybackReply, {
      transfer: [frame],
    });

  const emit = (frame: VideoFrame) => {
    if (signal.aborted || active !== task) {
      frame.close();

      return;
    }

    primer.push(frame, post);
  };

  try {
    await source.stream(
      from,
      {
        signal,
        target: () => task.target,
        lead: () => exactLeadSeconds(fps, filmFps),
        wait: () =>
          new Promise<void>((resolve) => {
            task.wake = resolve;
          }),
        paused: () => suspended,
      },
      emit,
    );

    if (!signal.aborted && active === task) {
      primer.finish(post);
      send({ type: "end", serial: task.serial });
    }
  } finally {
    primer.close();
  }
}

async function open(
  url: string,
  serial: number,
  filmRate: number,
  probe: boolean,
  knownFps: number | null,
) {
  stop();
  packets?.dispose();

  const source = new VideoPackets(url);

  packets = source;
  openOk = false;
  suspended = false;
  filmFps = filmRate > 0 ? filmRate : 30;
  fps = probe ? null : knownFps;
  clearPending();

  let result: OpenResult = "failed";

  try {
    result = (await source.open())
      ? "ok"
      : source.rejection === "unsupported"
        ? "unsupported"
        : "failed";
  } catch {
    result = source.rejection === "unsupported" ? "unsupported" : "failed";
  }

  if (packets !== source) return;

  if (result !== "ok") {
    send({ type: "opened", serial, result });
    source.dispose();
    packets = undefined;

    return;
  }

  send({ type: "opened", serial, result: "ok" });

  if (probe) {
    let rate: number | null = null;

    try {
      rate = await source.frameRate();
    } catch {
      rate = null;
    }

    if (packets !== source) return;
    fps = rate;
    send({ type: "rate", serial, fps: rate });
  }

  openOk = true;

  if (!suspended) {
    const queued = takePending();

    if (queued !== undefined) start(queued.serial, queued.time);
  }
}

self.addEventListener("message", ({ data }: MessageEvent<PlaybackRequest>) => {
  switch (data.type) {
    case "open":
      void open(data.url, data.serial, data.filmFps, data.probe, data.fps);

      return;
    case "seek":
      suspended = false;

      if (!openOk) {
        pending = { serial: data.serial, time: data.time };

        return;
      }

      clearPending();
      start(data.serial, data.time);

      return;
    case "target": {
      suspended = false;

      if (active !== undefined && active.serial === data.serial) {
        active.target = data.time;
        active.wake?.();

        return;
      }

      if (pending !== undefined && pending.serial === data.serial) {
        pending.time = data.time;

        if (openOk) {
          const queued = takePending();

          if (queued !== undefined) start(queued.serial, queued.time);
        }
      }

      return;
    }

    case "pause":
      suspended = true;
      active?.wake?.();

      return;
    case "release":
      stop();
      suspended = true;

      return;
    case "reset":
      stop();
      packets?.dispose();
      packets = undefined;
      openOk = false;
      suspended = false;
      fps = null;
      clearPending();
  }
});
