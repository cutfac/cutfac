import {
  exactLeadSeconds,
  FramePrimer,
  type OpenResult,
  type PlaybackReply,
  type PlaybackRequest,
} from "./playback-protocol.ts";
import { PlaybackTransfers } from "./playback-transfers.ts";
import { VideoPackets } from "./video-packets.ts";

interface Task {
  readonly serial: number;
  readonly controller: AbortController;
  readonly signal: AbortSignal;
  target: number;
  wake: (() => void) | undefined;
}

const transfers = new PlaybackTransfers();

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

function stop() {
  pending = undefined;
  active?.controller.abort();
  active?.wake?.();
}

async function pump() {
  if (active || !pending || !packets || !openOk || suspended) return;
  const { serial, time } = pending;
  pending = undefined;
  const controller = new AbortController();

  const task: Task = {
    serial,
    controller,
    signal: controller.signal,
    target: time,
    wake: undefined,
  };

  active = task;

  try {
    await run(task, time, packets);
  } catch {
    if (!task.signal.aborted) send({ type: "failed", serial });
  } finally {
    active = undefined;
    void pump();
  }
}

async function run(task: Task, from: number, source: VideoPackets) {
  const { signal } = task;
  const bytes = source.frameBytes;
  const primer = new FramePrimer<VideoFrame>(Math.floor(from * 1_000_000) + 1);
  const ready: VideoFrame[] = [];
  const enqueue = (frame: VideoFrame) => ready.push(frame);

  const wait = () =>
    new Promise<void>((resolve) => {
      task.wake = resolve;
    });

  const drain = () => {
    if (suspended) return;

    while (ready.length && transfers.available(bytes)) {
      const frame = ready.shift()!;
      const ticket = transfers.reserve(bytes);

      try {
        postMessage({ type: "frame", serial: task.serial, frame, ticket } satisfies PlaybackReply, {
          transfer: [frame],
        });
      } catch (error) {
        transfers.release(ticket);
        frame.close();
        throw error;
      }
    }
  };

  const emit = (frame: VideoFrame) => {
    primer.push(frame, enqueue);
    drain();
  };

  try {
    await source.stream(
      from,
      {
        signal,
        target: () => task.target,
        lead: () => exactLeadSeconds(fps, filmFps),
        wait,
        capacity: () => transfers.capacity(bytes) - primer.size - ready.length,
        paused: () => {
          drain();

          return suspended || !transfers.available(bytes);
        },
      },
      emit,
    );

    if (signal.aborted) return;
    primer.finish(enqueue);

    while (ready.length && !signal.aborted) {
      drain();

      if (ready.length) await wait();
    }

    if (!signal.aborted) send({ type: "end", serial: task.serial });
  } finally {
    primer.close();

    for (const frame of ready) frame.close();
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

  void pump();
}

self.addEventListener("message", ({ data }: MessageEvent<PlaybackRequest>) => {
  switch (data.type) {
    case "open":
      void open(data.url, data.serial, data.filmFps, data.probe, data.fps);

      return;
    case "seek":
      stop();
      suspended = false;
      pending = { serial: data.serial, time: data.time };
      void pump();

      return;
    case "target": {
      if (active !== undefined && active.serial === data.serial) {
        suspended = false;
        active.target = data.time;
        active.wake?.();

        return;
      }

      if (pending !== undefined && pending.serial === data.serial) {
        suspended = false;
        pending.time = data.time;
        void pump();
      }

      return;
    }

    case "credit":
      transfers.release(data.ticket);
      active?.wake?.();

      return;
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
  }
});
