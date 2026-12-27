import { expect, spyOn, test } from "bun:test";

import { syncComparison } from "../web/src/lib/side-by-side.ts";
import { decoders, doc, stage } from "./previewMediaSupport.ts";

test("the next clip is attached during playback and scrubbing but not idle", async () => {
  const first = doc.film.scenes[0]!;
  const scenes = [first, { ...first, id: "next", video: { src: "next.mp4" } }];
  const assets = { ...doc.assets, "next.mp4": "b" };
  using view = await stage(undefined, undefined, { ...doc, assets, film: { ...doc.film, scenes } });
  const standby = () => view.media.some((el) => el.src.includes("next.mp4"));
  expect(standby()).toBeFalse();
  view.player.play();
  expect(standby()).toBeTrue();
  view.player.pause();
  expect(standby()).toBeFalse();
  view.player.scrub(1);
  expect(standby()).toBeTrue();
  view.player.endScrub();
  expect(standby()).toBeFalse();
});

test.each([2, 4])(
  "%i matching panes share one decoder and never show a wrong native picture through startup, loop wrap and handoffs",
  async (count) => {
    using stack = new DisposableStack();

    const offsets = Array<number>(count).fill(0);
    const { streams, views, players, each, drawn, tick } = await offsetViews(offsets, stack);

    syncComparison(players, 0, true);

    for (let i = 1; i <= 6; i++) tick(i);
    expect(drawn()).toEqual(each([]));

    for (const view of views) view.video.pts = 233_333;
    tick(7);
    expect(drawn()).toEqual(each([]));
    expect(views.map((view) => view.ack())).toEqual(each(undefined));

    for (const view of views) view.video.pts = 900_000;
    const borrowed = streams[0]!.picture(266_667);
    tick(8);
    expect(borrowed.closed).toBeFalse();

    for (let i = 9; i <= 10; i++) tick(i);
    expect(players.map((player) => player.position)).toEqual(each(0));
    streams[0]!.picture(33_333);
    tick(11);
    expect(drawn()).toEqual(each([266_667, 33_333]));
    expect(views.map((view) => view.ack())).toEqual(each(1));
    syncComparison(players, count - 1, true);

    for (let i = 12; i <= 16; i++) tick(i);
    streams[0]!.picture(233_333);
    tick(17);
    syncComparison(players, 0, true);
    streams[0]!.picture(266_667);
    tick(18);
    expect(drawn()).toEqual(each([266_667, 33_333, 233_333, 266_667]));
    expect(views.map((view) => view.ack())).toEqual(each(8));
    expect(streams).toHaveLength(1);
    syncComparison(players, 0, false);
    expect(views.flatMap((view) => view.media).every((el) => el.paused)).toBeTrue();
    expect(streams.every((worker) => worker.closed)).toBeTrue();
  },
);

test.each(["source", "stamp", "offset", "time"])(
  "unmatched comparison %s holds an independent target worker without stale native fallback",
  async (reason) => {
    using clock = spyOn(performance, "now").mockReturnValue(0);
    const { streams, pane } = decoders();
    using audible = await pane();
    using muted = await pane();
    audible.video.pts = 900_000;
    muted.video.pts = 900_000;

    if (reason === "source" || reason === "stamp") {
      const change = reason === "source" ? { dir: "other" } : { assets: { "clip.webm": "b" } };
      muted.preview.update({ ...doc, ...change });
      muted.video.load();
    } else if (reason === "offset") {
      const scene = { ...doc.film.scenes[0]!, video: { src: "clip.webm", offset: 1 } };
      muted.preview.update({ ...doc, film: { ...doc.film, scenes: [scene] } });
    } else {
      muted.player.seek(1 / 30);
    }

    const starts = [audible.drawn.length, muted.drawn.length];
    const sameTarget = reason === "source" || reason === "stamp";
    const [first, second] = sameTarget ? [1 / 30, 66_667] : [2 / 30, 100_000];
    syncComparison([audible.player, muted.player], 0, true);
    const [audibleWorker, mutedWorker] = [streams[0]!, streams[1]!];
    const dir = reason === "source" ? "other" : "demo";
    const tag = reason === "stamp" ? "b" : "a";
    const [heardURL, mutedURL] = [new URL(audibleWorker.url), new URL(mutedWorker.url)];
    expect(`${heardURL.pathname}${heardURL.search}`).toBe("/files/demo/clip.webm?v=a");
    expect(`${mutedURL.pathname}${mutedURL.search}`).toBe(`/files/${dir}/clip.webm?v=${tag}`);
    audibleWorker.picture(33_333);
    clock.mockReturnValue(1000 / 30);
    muted.flush();
    expect([audible.drawn.slice(starts[0]), muted.drawn.slice(starts[1])]).toEqual([[33_333], []]);
    expect([audible.ack(), muted.ack()]).toEqual([1, undefined]);
    expect(streams.filter((worker) => !worker.closed)).toEqual([audibleWorker, mutedWorker]);
    expect(audibleWorker.time).toBeCloseTo(1 / 30, 5);
    expect(mutedWorker.time).toBeCloseTo(first, 5);
    mutedWorker.picture(second);
    clock.mockReturnValue((2 * 1000) / 30);
    muted.flush();
    expect(muted.drawn.slice(starts[1])).toEqual([second]);
    expect(muted.ack()).toBe(reason === "time" ? 3 : 2);
  },
);

test.each(["paused", "all muted", "unsupported", "failed", "verified"])(
  "linked comparison %s control presents practical native fallback with honest receipts",
  async (reason) => {
    const { streams, pane } = decoders();
    using audible = await pane();
    using muted = await pane();
    const players = [audible.player, muted.player];
    syncComparison(players, 0, true);

    if (reason === "all muted") syncComparison(players, -1, true);
    else if (reason === "paused" || reason === "verified") audible.player.pause();
    else if (reason === "failed") streams[0]!.dispatchEvent(new Event("error"));
    else if (reason === "unsupported") {
      const data = { type: "opened", serial: streams[0]!.opened, result: "unsupported" };
      streams[0]!.dispatchEvent(new MessageEvent("message", { data }));
    }

    audible.player.seek(1 / 30);
    const start = muted.drawn.length;
    muted.video.pts = reason === "verified" ? 33_333 : 900_000;
    muted.player.seek(1 / 30);
    expect(muted.drawn.slice(start)).toEqual(reason === "verified" ? [33_333] : [900_000]);
    expect(muted.ack()).toBe(reason === "verified" ? 1 : undefined);
    expect(streams.map((worker) => worker.closed)).toEqual([true]);
  },
);

test("a standalone comparison pane plays local native without borrowing a linked group's frame", async () => {
  using stack = new DisposableStack();
  const { streams, views } = await offsetViews([0, 0, 0], stack);
  const [audible, peer, standalone] = views;
  syncComparison([audible!.player, peer!.player], 0, true);
  const worker = streams[0]!;
  worker.picture(33_333);
  standalone!.player.toggleMute();
  standalone!.player.seek(1 / 30);
  const start = standalone!.drawn.length;
  standalone!.player.play();
  expect(standalone!.drawn.slice(start)).toEqual([900_000]);
  expect(standalone!.ack()).toBeUndefined();
  expect(streams).toEqual([worker]);
});

const fps30 = { num: 30, den: 1 };

const sourcePts = (frame: number, offset: number) =>
  Math.round(((frame + offset) * 1_000_000) / 30);

const offsetDoc = (offset: number, fps = fps30, src = "clip.mp4") => ({
  ...doc,
  assets: { [src]: "a" },
  film: { ...doc.film, fps, scenes: [{ ...doc.film.scenes[0]!, video: { src, offset } }] },
});

async function offsetViews(
  offsets: readonly number[],
  stack: DisposableStack,
  fps = fps30,
  loopEnd = 0.32,
  source: (offset: number) => string = () => "clip.mp4",
) {
  const clock = stack.use(spyOn(performance, "now").mockReturnValue(0));
  const { streams, pane } = decoders();
  const views: Awaited<ReturnType<typeof pane>>[] = [];

  for (const offset of offsets)
    views.push(stack.use(await pane(offsetDoc(offset, fps, source(offset)))));

  for (const view of views) {
    view.player.setLoop({ start: 0, end: loopEnd });
    view.video.pts = 900_000;
  }

  const starts = views.map((view) => view.drawn.length);

  const at = (ms: number) => {
    clock.mockReturnValue(ms);
    views.at(-1)!.flush();
  };

  return {
    streams,
    views,
    players: views.map((view) => view.player),
    each: <T>(value: T) => views.map(() => value),
    drawn: () => views.map((view, index) => view.drawn.slice(starts[index])),
    overflowAt: (frame = 0) => {
      const rate = fps.num / fps.den;
      const distinct = [...new Set(offsets)];

      const covered = distinct.filter((offset) =>
        streams.some((worker) => Math.round(worker.time * rate) === frame + offset),
      );

      const uncovered = distinct.filter((offset) => !covered.includes(offset));

      expect(covered).toHaveLength(2);
      expect(uncovered).toHaveLength(1);
      const overflow = uncovered[0]!;
      const panes = views.map((view, index) => ({ view, index, offset: offsets[index]! }));

      return { overflow, panes, entries: panes.filter((entry) => entry.offset === overflow) };
    },
    at,
    accept: (rate = 30) => {
      for (const worker of streams) {
        for (const data of [
          { type: "opened", serial: worker.opened, result: "ok" },
          { type: "rate", serial: worker.opened, fps: rate },
        ])
          worker.dispatchEvent(new MessageEvent("message", { data }));
      }
    },
    feedAhead: (ahead: number) => {
      for (const worker of streams) {
        worker.picture(Math.round((worker.time + (ahead * fps.den) / fps.num) * 1_000_000));
      }
    },
    tick: (index: number) => at((index * 1000 * fps.den) / fps.num),
  };
}

test("clip-offset variants share a worker per source time and keep both through loop, handoffs and failure", async () => {
  using stack = new DisposableStack();
  const offsets = [0, 0, 30] as const;

  const group = await offsetViews(offsets, stack);
  const { streams, views, players, each, drawn, accept, feedAhead, tick } = group;

  syncComparison(players, 0, true);
  accept();

  for (let i = 1; i <= 6; i++) tick(i);
  expect(drawn()).toEqual(each([]));
  expect(streams).toHaveLength(2);
  const workers = [...streams];

  const expectWorkers = () => {
    expect(streams).toHaveLength(2);
    expect(streams.every((worker) => workers.includes(worker) && !worker.closed)).toBeTrue();
  };

  const advance = (frame: number, expected: number, ahead = 1) => {
    feedAhead(ahead);
    tick(frame);
    expect(views.map((view) => view.ack())).toEqual(each(expected));
  };

  advance(7, 7);
  advance(9, 9, 2);
  expectWorkers();
  const beforeWrap = streams.map((worker) => worker.serial);
  tick(10);
  expect(players.map((player) => player.position)).toEqual(each(0));
  expect(views.map((view) => view.ack())).toEqual(each(undefined));
  expectWorkers();
  const wrapped = streams.map((worker) => worker.serial);
  expect(wrapped.every((serial, index) => serial > beforeWrap[index]!)).toBeTrue();
  advance(11, 1);
  syncComparison(players, 2, true);
  advance(12, 2);
  expectWorkers();
  syncComparison(players, 1, true);
  advance(13, 3);
  expectWorkers();
  expect(streams.map((worker) => worker.serial)).toEqual(wrapped);
  expect(drawn()).toEqual(
    views.map((_, index) => [7, 9, 1, 2, 3].map((frame) => sourcePts(frame, offsets[index]!))),
  );
  expect(drawn().flat()).not.toContain(900_000);

  for (const worker of streams) worker.dispatchEvent(new Event("error"));

  tick(14);
  expect(views.map((view) => [view.drawn.at(-1), view.ack()])).toEqual(each([900_000, undefined]));
});

test("a third distinct clip offset over the two-worker budget hides stale native frames until a real one arrives", async () => {
  using stack = new DisposableStack();
  const offsets = [0, 0, 30, 60, 60] as const;

  const { streams, views, players, each, drawn, accept, feedAhead, overflowAt, tick } =
    await offsetViews(offsets, stack, fps30, 0.6, (offset) =>
      offset === 60 ? "clip.mp4" : "clip.webm",
    );

  syncComparison(players, 0, true);
  accept();

  for (let i = 1; i <= 2; i++) tick(i);
  expect(drawn()).toEqual(each([]));
  expect(streams).toHaveLength(2);
  const { overflow, panes, entries: native } = overflowAt(2);

  expect(native).toHaveLength(2);
  expect(native.filter(({ view }) => !view.video.paused)).toHaveLength(1);
  const owner = native.find(({ view }) => !view.video.paused)!;
  owner.view.video.pts = sourcePts(4, owner.offset);
  feedAhead(2);
  tick(4);
  expect(native.filter(({ view }) => !view.video.paused)).toHaveLength(1);

  for (const { view, index, offset } of panes) {
    expect(view.ack()).toBe(4);
    expect(drawn()[index]).toEqual([sourcePts(4, offset)]);
  }

  const follower = native.find((entry) => entry !== owner)!;
  const workers = [...streams];

  const audible = () =>
    views.flatMap((view, index) =>
      view.media
        .filter((el) => el.src !== "" && !el.paused && !el.muted && el.volume > 0)
        .map((el) => ({ index, el })),
    );

  const expectWorkers = () => {
    expect(streams).toEqual(workers);
    expect(streams.every((worker) => !worker.closed)).toBeTrue();
  };

  const stale = [sourcePts(4, overflow)];

  const expectNative = (pts: number[], ack?: number) => {
    for (const { index: i, view: v } of native) expect([drawn()[i], v.ack()]).toEqual([pts, ack]);
  };

  follower.view.video.pts = stale[0]!;

  for (const [index, expected] of [owner, follower].entries()) {
    const frame = 5.1 + index * 0.2;
    tick(frame);
    expectNative(stale);
    syncComparison(players, expected.index, true);
    expectNative(stale);
    const heard = audible();
    expect(heard.map((entry) => entry.index)).toEqual([expected.index]);
    const source = new URL(heard[0]!.el.src, location.href);
    expect(`${source.pathname}${source.search}`).toBe("/files/demo/clip.mp4?v=a");
    expect(heard[0]!.el.currentTime).toBeCloseTo((frame + overflow) / 30, 3);
    expectWorkers();
  }

  for (let frame = 6; frame <= 10; frame++) {
    tick(frame);
    expectNative(stale);
  }

  syncComparison(players, 0, true);
  expectNative(stale);
  const recovered = sourcePts(11, overflow);
  owner.view.video.pts = recovered;
  tick(11);
  expectNative([...stale, recovered], 11);
  expectWorkers();
  owner.view.player.pause();
  owner.view.preview.dispose();
  expect(owner.view.player.getState().paused).toBeTrue();
  expect(follower.view.player.getState().paused).toBeFalse();
  expect(follower.view.player.comparison?.players).toBe(players);
  expect(audible().map(({ index }) => index)).toEqual([0]);
  feedAhead(1);
  const next = sourcePts(12, overflow);
  follower.view.video.pts = next;
  tick(12);
  expect(follower.view.ack()).toBe(12);
  expect(follower.view.drawn.at(-1)).toBe(next);
  expectWorkers();
  syncComparison(players, follower.index, false);
  expect(views.flatMap((view) => view.media).every((el) => el.paused)).toBeTrue();
  expect(streams.every((worker) => worker.closed)).toBeTrue();
});

test.each(["display", "coded"])(
  "an oversize native %s frame cannot keep its pair and immediately falls back to unverified native",
  async (kind) => {
    using stack = new DisposableStack();
    const { players, accept, overflowAt, tick } = await offsetViews([0, 30, 60], stack);
    syncComparison(players, 0, true);
    accept();
    const { view: pane } = overflowAt().entries[0]!;

    pane.video.videoWidth = kind === "display" ? 4096 : 3840;
    pane.video.codedWidth = kind === "coded" ? 4096 : 3840;
    const start = pane.drawn.length;
    tick(1);
    expect(pane.ack()).toBeUndefined();
    expect(pane.drawn.slice(start)).toEqual([900_000]);
  },
);

test("a slow linked comparison keeps its early picture for the next film frame", async () => {
  using stack = new DisposableStack();
  const offsets = [0, 2, 4] as const;
  const fps = { num: 4, den: 1 };
  const { players, drawn, accept, at, overflowAt } = await offsetViews(offsets, stack, fps, 1.25);

  syncComparison(players, 0, true);
  accept(4);

  const { overflow, entries } = overflowAt();
  const { index, view: pane } = entries[0]!;
  const framePts = (frame: number) => Math.round(((frame + overflow) * 1_000_000) / 4);

  pane.video.pts = framePts(1);

  for (let ms = 1000 / 60; ms < 230; ms += 1000 / 60) at(ms);
  pane.video.pts = framePts(2);
  at(250);
  expect(drawn()[index]).toEqual([framePts(1)]);
  expect(pane.ack()).toBe(1);
});

test("a 1fps linked comparison advances native playback past 500ms without seeking and keeps its receipts", async () => {
  using stack = new DisposableStack();
  const fps = { num: 1, den: 1 };
  const slow = await offsetViews([0, 1, 2], stack, fps, 3.25);
  const { players, views, drawn, accept, at, overflowAt } = slow;

  for (const view of views) view.video.duration = 10;
  syncComparison(players, 0, true);
  accept(1);
  const { index, offset, view: pane } = overflowAt().entries[0]!;
  let current = pane.video.currentTime;
  let seeks = 0;
  Object.defineProperty(pane.video, "currentTime", {
    get: () => current,
    set: (value: number) => {
      seeks += 1;
      current = value;
    },
  });

  for (let ms = 250; ms <= 2250; ms += 250) {
    if (!pane.video.paused) current += 0.25 * pane.video.playbackRate;
    pane.video.pts = Math.floor(current) * 1_000_000;
    at(ms);
  }

  expect(seeks).toBe(0);
  expect(drawn()[index]).toEqual([0, 1, 2].map((frame) => (frame + offset) * 1_000_000));
  expect(pane.ack()).toBe(2);
});

test("an unsupported linked MP4 worker keeps practical native pictures without receipts or reopening", async () => {
  using stack = new DisposableStack();
  const { streams, views, players, each, drawn, tick } = await offsetViews([0, 0], stack);

  syncComparison(players, 0, true);
  expect(streams).toHaveLength(1);
  const worker = streams[0]!;
  const data = { type: "opened", serial: worker.opened, result: "unsupported" };
  worker.dispatchEvent(new MessageEvent("message", { data }));
  tick(1);
  tick(2);
  expect(streams).toEqual([worker]);
  expect(views.map((view) => view.ack())).toEqual(each(undefined));
  expect(drawn()).toEqual(each([900_000, 900_000]));
});

test("a millisecond-quantized native predecessor waits for its successor before covering the next film frame", async () => {
  using stack = new DisposableStack();
  const offsets = [0, 30, 60] as const;
  const { players, drawn, accept, overflowAt, tick } = await offsetViews(offsets, stack);

  syncComparison(players, 0, true);
  accept();

  const { overflow, entries } = overflowAt();
  const { index, view: pane } = entries[0]!;
  const offset = sourcePts(0, overflow);

  pane.video.pts = offset + 33_000;
  pane.video.frameDuration = 34_000;
  tick(1);
  expect(pane.ack()).toBeUndefined();

  pane.video.pts = offset + 67_000;
  pane.video.frameDuration = 33_000;
  tick(2);
  expect(drawn()[index]).toEqual([offset + 33_000]);
  expect(pane.ack()).toBe(2);
});
