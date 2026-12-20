import { expect, test } from "bun:test";

import {
  EXACT_FORWARD_JUMP,
  ExactFrameRing,
  FramePrimer,
  exactFrameCurrent,
  exactLeadSeconds,
  exactShotKey,
  exactStreamAction,
  exactTarget,
  sameFrameRate,
  usesExactPlayback,
} from "../web/src/lib/playback-frames.ts";

interface FakeFrame {
  readonly timestamp: number;
  readonly codedWidth: number;
  readonly codedHeight: number;
  closed: boolean;
  close(): void;
}

const fake = (timestamp: number, width = 2, height = 2): FakeFrame => {
  const frame: FakeFrame = {
    timestamp,
    codedWidth: width,
    codedHeight: height,
    closed: false,
    close() {
      frame.closed = true;
    },
  };

  return frame;
};

const film = { num: 30, den: 1 };

test("only speed changes and mismatched source frame rates take the exact playback path", () => {
  expect(usesExactPlayback(undefined, film, "ok", 30)).toBe(false);
  expect(usesExactPlayback(1, film, "ok", 30)).toBe(false);
  expect(usesExactPlayback(1, film, "ok", 24)).toBe(true);
  expect(usesExactPlayback(1, film, "ok", 30000 / 1001)).toBe(true);
  expect(usesExactPlayback(1, film, "ok", null)).toBe(false);
  expect(usesExactPlayback(1, film, "pending", null)).toBe(false);
  expect(usesExactPlayback(1, film, "unsupported", null)).toBe(false);
  expect(usesExactPlayback(1, film, "failed", null)).toBe(false);

  expect(usesExactPlayback(1.5, film, "pending", null)).toBe(true);
  expect(usesExactPlayback(0.5, film, "ok", 30)).toBe(true);
  expect(usesExactPlayback(2, film, "unsupported", null)).toBe(false);
  expect(usesExactPlayback(2, film, "failed", null)).toBe(false);

  expect(sameFrameRate(30000 / 1001, { num: 30000, den: 1001 })).toBe(true);
  expect(usesExactPlayback(1, { num: 30000, den: 1001 }, "ok", 30000 / 1001)).toBe(false);
});

test("the exact target is the source time of pictureAt for the composition frame", () => {
  expect(exactTarget(film, { src: "a.mp4", speed: 1.5 }, 1)).toBeCloseTo(1 / 30);
  expect(exactTarget(film, { src: "a.mp4" }, 3)).toBeCloseTo(3 / 30);
  expect(exactTarget(film, { src: "a.mp4", speed: 0.5, phase: 0.5 }, 2)).toBeCloseTo(1 / 30);
  expect(exactTarget(film, { src: "a.mp4", offset: 7 }, 5)).toBeCloseTo(12 / 30);
  expect(exactTarget(film, { src: "a.mp4", speed: 2, phase: 0.3 }, 1)).toBeCloseTo(2 / 30);
});

test("a shot's exact identity includes its source and timing parameters", () => {
  const base = exactShotKey("clip", 0, { src: "a.mp4", speed: 1 });
  expect(exactShotKey("clip", 0, { src: "a.mp4", speed: 1 })).toBe(base);
  expect(exactShotKey("clip", 60, { src: "a.mp4", speed: 1 })).not.toBe(base);
  expect(exactShotKey("other", 0, { src: "a.mp4", speed: 1 })).not.toBe(base);
  expect(exactShotKey("clip", 0, { src: "b.mp4", speed: 1 })).not.toBe(base);
  expect(exactShotKey("clip", 0, { src: "a.mp4", speed: 2 })).not.toBe(base);
  expect(exactShotKey("clip", 0, { src: "a.mp4", speed: 1, phase: 0.5 })).not.toBe(base);
  expect(exactShotKey("clip", 0, { src: "a.mp4", speed: 1, offset: 3 })).not.toBe(base);
});

test("a frame older than one source frame is rejected unless the stream proved it final", () => {
  expect(exactFrameCurrent(0, 0.2, false, 30)).toBe(false);
  expect(exactFrameCurrent(0, 0.2, true, 30)).toBe(true);
  expect(exactFrameCurrent(2 / 30, 2 / 30, false, 30)).toBe(true);
  expect(exactFrameCurrent(1 / 30, 2 / 30, false, 30)).toBe(false);
  expect(exactFrameCurrent(1 / 30 + 0.001, 2 / 30, false, 30)).toBe(true);
  expect(exactFrameCurrent(0, 1 / 30, false, 24)).toBe(true);
  expect(exactFrameCurrent(0, 0.05, false, 30)).toBe(false);
  expect(exactFrameCurrent(0, 0.05, false, null)).toBe(false);
  expect(exactFrameCurrent(0, 0.05, true, null)).toBe(true);
});

test("a source frame held across consecutive film-frame targets at speed below 1 stays current", () => {
  const rate = { num: 30, den: 1 };

  for (const track of [
    { src: "a.mp4", speed: 0.5 },
    { src: "a.mp4", speed: 0.5, phase: 0.5 },
  ]) {
    const targets = Array.from({ length: 60 }, (_, frame) => exactTarget(rate, track, frame));
    let repeats = 0;

    for (let frame = 1; frame < targets.length; frame++) {
      const target = targets[frame] ?? 0;

      if (target !== targets[frame - 1]) continue;
      repeats++;

      for (const sourceFps of [30, 24]) {
        const sourceIndex = Math.floor(target * sourceFps + 1e-6);
        const timestamp = Math.trunc((sourceIndex / sourceFps) * 1_000_000) / 1_000_000;

        expect(exactFrameCurrent(timestamp, target, false, sourceFps)).toBe(true);
      }
    }

    expect(repeats).toBeGreaterThan(0);
  }

  expect(exactFrameCurrent(0, 1 / 30, false, 30)).toBe(false);
});

test("lookahead keeps at least two film frames even for a 120 fps source", () => {
  expect(exactLeadSeconds(120, 30)).toBeCloseTo(2 / 30);
  expect(exactLeadSeconds(30, 30)).toBeCloseTo(3 / 30);
  expect(exactLeadSeconds(24, 30)).toBeCloseTo(3 / 24);
  expect(exactLeadSeconds(120, 120)).toBeCloseTo(3 / 120);
  expect(exactLeadSeconds(null, 30)).toBeCloseTo(3 / 30);
});

test("a ring picks the latest frame at or before the target", () => {
  const ring = new ExactFrameRing<FakeFrame>();
  const a = fake(100_000);
  const b = fake(200_000);
  const c = fake(300_000);

  ring.add(a);
  ring.add(b);
  ring.add(c);

  expect(ring.at(0.05)).toBeUndefined();
  expect(ring.at(0.1)).toBe(a);
  expect(ring.at(0.15)).toBe(a);
  expect(ring.at(0.2)).toBe(b);
  expect(ring.at(0.25)).toBe(b);
  expect(ring.at(0.3)).toBe(c);
  expect(ring.at(1)).toBe(c);
  expect(ring.ahead(0.2)).toBe(true);
  expect(ring.ahead(0.3)).toBe(false);
});

test("frame lookup tolerates the single microsecond truncation of frame timestamps", () => {
  const ring = new ExactFrameRing<FakeFrame>();
  const frame = fake(100_001);

  ring.add(frame);
  expect(ring.at(0.1)).toBe(frame);
});

test("a duplicate timestamp closes the later frame and keeps the first", () => {
  const ring = new ExactFrameRing<FakeFrame>();
  const first = fake(100_000);
  const second = fake(100_000);

  expect(ring.add(first)).toBe(true);
  expect(ring.add(second)).toBe(false);
  expect(second.closed).toBe(true);
  expect(first.closed).toBe(false);
  expect(ring.size).toBe(1);
  expect(ring.at(0.1)).toBe(first);
});

test("trimming closes frames that fell behind the best frame at the target", () => {
  const ring = new ExactFrameRing<FakeFrame>();
  const old = fake(0);
  const older = fake(100_000);
  const best = fake(200_000);
  const future = fake(300_000);

  ring.add(old);
  ring.add(older);
  ring.add(best);
  ring.add(future);
  ring.trim(0.2);

  expect(old.closed).toBe(true);
  expect(older.closed).toBe(true);
  expect(best.closed).toBe(false);
  expect(future.closed).toBe(false);
  expect(ring.size).toBe(2);
  expect(ring.oldestMicros).toBe(200_000);
  expect(ring.newestMicros).toBe(300_000);
});

test("trimming before the first frame keeps future frames", () => {
  const ring = new ExactFrameRing<FakeFrame>();
  const future = fake(300_000);

  ring.add(future);
  ring.trim(0.1);

  expect(future.closed).toBe(false);
  expect(ring.at(0.1)).toBeUndefined();
  expect(ring.size).toBe(1);
});

test("trim at the exact frame timestamp keeps that frame", () => {
  const ring = new ExactFrameRing<FakeFrame>();
  const frame = fake(200_000);
  const earlier = fake(100_000);

  ring.add(earlier);
  ring.add(frame);
  ring.trim(0.2);

  expect(earlier.closed).toBe(true);
  expect(frame.closed).toBe(false);
  expect(ring.at(0.2)).toBe(frame);
});

test("the ring stays within its frame count and records the dropped lookahead gap", () => {
  const ring = new ExactFrameRing<FakeFrame>(3, 1_000_000_000);
  const frames = [0, 100_000, 200_000, 300_000].map((timestamp) => fake(timestamp));

  ring.trim(0);

  for (const frame of frames) ring.add(frame);

  expect(ring.size).toBe(3);
  expect(frames[3]?.closed).toBe(true);
  expect(ring.newestMicros).toBe(200_000);
  expect(ring.gapMicros).toBe(300_000);
});

test("the ring stays within its byte budget", () => {
  const frameBytes = 1000 * 1000 * 4;
  const ring = new ExactFrameRing<FakeFrame>(12, frameBytes * 2);
  const frames = [0, 100_000, 200_000].map((timestamp) => fake(timestamp, 1000, 1000));

  ring.trim(0);

  for (const frame of frames) ring.add(frame);

  expect(ring.size).toBe(2);
  expect(ring.bytes).toBeLessThanOrEqual(frameBytes * 2);
  expect(frames[2]?.closed).toBe(true);
  expect(ring.gapMicros).toBe(200_000);
});

test("clear closes every frame and resets the ring and its gap", () => {
  const ring = new ExactFrameRing<FakeFrame>(2, 1_000_000_000);
  const a = fake(0);
  const b = fake(100_000);
  const c = fake(200_000);

  ring.add(a);
  ring.add(b);
  ring.add(c);
  expect(ring.gapMicros).toBe(200_000);

  ring.clear();

  expect(a.closed).toBe(true);
  expect(b.closed).toBe(true);
  expect(c.closed).toBe(true);
  expect(ring.size).toBe(0);
  expect(ring.bytes).toBe(0);
  expect(ring.gapMicros).toBeUndefined();
});

test("the frame at the start time is held and posted before the next frame", () => {
  const posted: number[] = [];
  const primer = new FramePrimer<FakeFrame>(1);
  const first = fake(0);
  const second = fake(33_333);
  const third = fake(66_666);
  const post = (frame: FakeFrame) => posted.push(frame.timestamp);

  primer.push(first, post);
  expect(posted).toEqual([]);

  primer.push(second, post);
  expect(posted).toEqual([0, 33_333]);

  primer.push(third, post);
  expect(posted).toEqual([0, 33_333, 66_666]);

  primer.finish(post);
  expect(posted).toEqual([0, 33_333, 66_666]);
});

test("a seek holds only the latest frame at or before its start", () => {
  const posted: number[] = [];
  const primer = new FramePrimer<FakeFrame>(150_000);
  const a = fake(0);
  const b = fake(100_000);
  const c = fake(200_000);
  const post = (frame: FakeFrame) => posted.push(frame.timestamp);

  primer.push(a, post);
  primer.push(b, post);

  expect(a.closed).toBe(true);
  expect(b.closed).toBe(false);
  expect(posted).toEqual([]);

  primer.push(c, post);
  expect(posted).toEqual([100_000, 200_000]);
  expect(b.closed).toBe(false);

  primer.finish(post);
  expect(posted).toEqual([100_000, 200_000]);
});

test("finish posts a held frame at the end of the stream and close drops it", () => {
  const posted: number[] = [];
  const primer = new FramePrimer<FakeFrame>(1);
  const only = fake(0);
  const post = (frame: FakeFrame) => posted.push(frame.timestamp);

  primer.push(only, post);
  primer.finish(post);
  expect(posted).toEqual([0]);

  const another = new FramePrimer<FakeFrame>(1);
  const dropped = fake(0);

  another.push(dropped, post);
  another.close();
  expect(dropped.closed).toBe(true);
  expect(posted).toEqual([0]);
});

test("frames after the start time post immediately even without an earlier frame", () => {
  const posted: number[] = [];
  const primer = new FramePrimer<FakeFrame>(1);

  primer.push(fake(33_333), (frame) => posted.push(frame.timestamp));
  expect(posted).toEqual([33_333]);
});

test("streams reuse while the target advances, and restart on seeks, loops and jumps", () => {
  const window = { url: "a.mp4", key: "clip", last: 1, newest: 1.2 };

  expect(exactStreamAction(window, { url: "a.mp4", key: "clip", target: 1.05 })).toBe("reuse");
  expect(
    exactStreamAction(window, { url: "a.mp4", key: "clip", target: 1.2 + EXACT_FORWARD_JUMP }),
  ).toBe("reuse");
  expect(
    exactStreamAction(window, {
      url: "a.mp4",
      key: "clip",
      target: 1.2 + EXACT_FORWARD_JUMP + 0.001,
    }),
  ).toBe("restart");
  expect(exactStreamAction(window, { url: "a.mp4", key: "clip", target: 0.5 })).toBe("restart");
  expect(exactStreamAction(window, { url: "a.mp4", key: "clip", target: 1 - 0.00005 })).toBe(
    "reuse",
  );
  expect(exactStreamAction(window, { url: "b.mp4", key: "clip", target: 1 })).toBe("restart");
  expect(exactStreamAction(window, { url: "a.mp4", key: "other", target: 1 })).toBe("restart");
});

test("an empty stream restarts only on a large forward jump or a backward target", () => {
  const window = { url: "a.mp4", key: "clip", last: 1, newest: undefined };

  expect(exactStreamAction(window, { url: "a.mp4", key: "clip", target: 1.2 })).toBe("reuse");
  expect(
    exactStreamAction(window, { url: "a.mp4", key: "clip", target: 1 + EXACT_FORWARD_JUMP + 0.1 }),
  ).toBe("restart");
  expect(exactStreamAction(window, { url: "a.mp4", key: "clip", target: 0.99 })).toBe("restart");
});
