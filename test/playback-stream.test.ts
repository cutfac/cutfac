import { expect, test } from "bun:test";

import type { PlaybackReply, PlaybackRequest } from "../web/src/lib/playback-protocol.ts";
import { Stream, type StreamWorker } from "../web/src/lib/playback-stream.ts";

function picture(close: () => void) {
  // SAFETY: the ring only reads the timestamp, coded size and close method.
  return { timestamp: 0, codedWidth: 16, codedHeight: 16, close } as VideoFrame;
}

function fakeWorker() {
  const posted: PlaybackRequest[] = [];
  let message: ((event: MessageEvent<PlaybackReply>) => void) | undefined;
  let terminated = false;

  const worker: StreamWorker = {
    postMessage(request) {
      posted.push(request);
    },
    onMessage(listener) {
      message = listener;
    },
    onError() {},
    terminate() {
      terminated = true;
    },
  };

  return {
    worker,
    posted,
    serial(type: "open" | "seek") {
      const request = posted.findLast((entry) => entry.type === type);

      if (request?.type !== type) throw new Error(`Missing ${type} request`);

      return request.serial;
    },
    emit(reply: PlaybackReply) {
      message?.(new MessageEvent("message", { data: reply }));
    },
    get terminated() {
      return terminated;
    },
  };
}

test("a bound stream opens with its known rate and does not ask the worker to probe", () => {
  const fake = fakeWorker();
  const stream = new Stream(fake.worker);

  stream.open("http://localhost/a.mp4", 30, false, 24);

  expect(stream.fps).toBe(24);
  expect(fake.posted).toEqual([
    {
      type: "open",
      serial: 0,
      url: "http://localhost/a.mp4",
      filmFps: 30,
      probe: false,
      fps: 24,
    },
  ]);
});

test("a probe stream asks the worker for the rate and updates fps from its reply", () => {
  const fake = fakeWorker();
  const stream = new Stream(fake.worker);
  const rates: Array<number | null> = [];

  stream.onRate = (fps) => rates.push(fps);
  stream.open("http://localhost/b.mp4", 30, true, null);

  expect(stream.fps).toBeNull();
  expect(fake.posted[0]).toMatchObject({ type: "open", probe: true, fps: null });

  fake.emit({ type: "rate", serial: fake.serial("open"), fps: 24 });
  expect(stream.fps).toBe(24);
  expect(rates).toEqual([24]);
});

test("a recycled stream rejects late replies from the previous source's first seek", () => {
  const fake = fakeWorker();
  const stream = new Stream(fake.worker);
  stream.open("http://localhost/a.mp4", 30, true, null);
  stream.seek(0);
  const open = fake.serial("open");
  const seek = fake.serial("seek");
  stream.recycle();
  stream.open("http://localhost/b.mp4", 30, true, null);
  stream.seek(0);

  let closed = false;

  const late = picture(() => {
    closed = true;
  });

  fake.emit({ type: "rate", serial: open, fps: 24 });
  fake.emit({ type: "frame", serial: seek, frame: late });
  fake.emit({ type: "end", serial: seek });
  fake.emit({ type: "failed", serial: seek });

  expect({ closed, fps: stream.fps, eof: stream.eof, failed: stream.failed }).toEqual({
    closed: true,
    fps: null,
    eof: false,
    failed: false,
  });
  const current = picture(() => {});
  fake.emit({ type: "rate", serial: fake.serial("open"), fps: 30 });
  fake.emit({ type: "frame", serial: fake.serial("seek"), frame: current });
  expect(stream.fps).toBe(30);
  expect(stream.ring.at(0)).toBe(current);
  stream.dispose();
});

test("releasing a paused stream keeps the worker and resumes by seeking", () => {
  const fake = fakeWorker();
  const stream = new Stream(fake.worker);

  stream.open("http://localhost/a.mp4", 30, false, 24);
  stream.seek(0);
  fake.emit({ type: "opened", serial: fake.serial("open"), result: "ok" });
  fake.emit({ type: "end", serial: fake.serial("seek") });
  expect(stream.eof).toBe(true);

  fake.posted.length = 0;
  stream.pause();
  stream.release();

  expect(fake.posted).toEqual([{ type: "pause" }, { type: "release" }]);
  expect(stream.released).toBe(true);
  expect(stream.eof).toBe(false);
  expect(stream.ring.size).toBe(0);

  fake.posted.length = 0;
  stream.advance(2);
  expect(fake.posted).toEqual([]);

  stream.seek(2);
  expect(fake.posted).toEqual([{ type: "seek", serial: 2, time: 2 }]);
  expect(stream.released).toBe(false);
  expect(stream.suspended).toBe(false);
  expect(fake.terminated).toBe(false);
});
