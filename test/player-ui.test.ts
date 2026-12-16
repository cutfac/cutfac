import { expect, test } from "bun:test";

import { Player } from "../web/src/lib/player.ts";

test("the editor can start background previews when the first frame loads or fails", () => {
  const player = new Player();

  const video: EventTarget & { readyState: number } = Object.assign(new EventTarget(), {
    currentTime: 0,
    duration: 10,
    paused: true,
    muted: false,
    HAVE_CURRENT_DATA: 2,
    readyState: 1,
    getAttribute: () => "duck.mp4?v=1",
  });

  // SAFETY: This event target supplies the media properties read during loading.
  player.attach(video as HTMLVideoElement);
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
