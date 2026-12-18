import { expect, test } from "bun:test";

import { Player, type ScrubDisplay } from "../web/src/lib/player.ts";

function attachVideo(display?: ScrubDisplay) {
  const player = new Player();

  const video: EventTarget & { readyState: number; currentTime: number } = Object.assign(
    new EventTarget(),
    {
      currentTime: 0,
      duration: 10,
      paused: true,
      play: () => Promise.resolve(),
      muted: false,
      HAVE_CURRENT_DATA: 2,
      readyState: 1,
      currentSrc: "duck.mp4?v=1",
      getAttribute: () => "duck.mp4?v=1",
    },
  );

  // SAFETY: The event target supplies the media properties Player reads during loading and seeking.
  const detach = player.attach(video as HTMLVideoElement, display);

  return { player, video, detach };
}

test("the editor can start background previews when the first frame loads or fails", () => {
  const { video, player } = attachVideo();
  video.dispatchEvent(new Event("loadedmetadata"));
  expect(player.getState().duration).toBe(10);
  expect(player.getState().settledSrc).toBeUndefined();

  video.readyState = 2;
  video.dispatchEvent(new Event("loadeddata"));
  expect(player.getState().settledSrc).toBe("duck.mp4?v=1");

  video.readyState = 1;
  video.dispatchEvent(new Event("timeupdate"));
  expect(player.getState().settledSrc).toBe("duck.mp4?v=1");

  video.readyState = 0;
  video.dispatchEvent(new Event("emptied"));
  expect(player.getState().settledSrc).toBeUndefined();
  video.dispatchEvent(new Event("error"));
  expect(player.getState().settledSrc).toBe("duck.mp4?v=1");
});

test("a paused seek lands inside the requested frame when the browser truncates to microseconds", () => {
  const { video, player, detach } = attachVideo();
  const sample = () => Math.floor((Math.floor(video.currentTime * 1_000_000) * 30) / 1_000_000);
  player.seek(20 / 30);
  expect(sample()).toBe(20);
  video.dispatchEvent(new Event("seeked"));
  expect(player.getState().time).toBe(20 / 30);
  detach?.();
});

test("a paused preview owns the playhead until native playback takes over at the selected time", () => {
  const shown: number[] = [];

  const { video, player } = attachVideo({
    show: () => true,
    seek: (time) => {
      shown.push(time);

      return true;
    },
    release: () => {},
  });

  video.readyState = 2;
  video.dispatchEvent(new Event("loadedmetadata"));
  player.seek(7);
  player.scrub(2);
  player.endScrub();
  video.dispatchEvent(new Event("seeked"));
  expect(shown).toEqual([7, 2]);
  expect(video.currentTime).toBe(0);
  expect(player.getState().time).toBe(2);
  player.play();
  expect(video.currentTime).toBeCloseTo(2, 4);
});
