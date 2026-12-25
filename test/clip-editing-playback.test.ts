import { expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";

import type { ClipCommand } from "../src/core/clipCommands.ts";
import { defineVideo } from "../src/core/composition.ts";
import type { LiveFilm } from "../web/src/lib/composition-preview.ts";
import type { PlayerState } from "../web/src/lib/player.ts";
import { board, installFakeWindow } from "./canvasWindowDom.ts";
import { asksFor, fakeServer, live, noop } from "./canvasWindowFilmRow.ts";
import { episode } from "./editorTabsSupport.ts";

installFakeWindow();

const volume: ClipCommand = { kind: "volume", range: { from: 30, until: 60 }, level: 0.5 };

const trim: ClipCommand = { kind: "trim", range: { from: 0, until: 15 } };

/**
 * A muted, looping three-second live film playing from one second in, on a clock the test moves,
 * whose clip edits wait on `saved` to answer.
 */
async function playing(id: string) {
  const { useClipEditing } = await import("../web/src/components/editor/use-clip-editing.ts");
  const item = episode(id);
  const { session, render, unmount } = await board(item);
  const { player } = session;
  let now = 10_000;
  const clock = spyOn(performance, "now").mockImplementation(() => now);

  const doc: LiveFilm = {
    ...live,
    id: item.id,
    dir: item.dir,
    film: defineVideo({
      ...live.film,
      scenes: [
        { id: "shot", frames: 90, background: "#000000", video: { src: "clip.mp4" }, layers: [] },
      ],
    }),
  };

  const saved = Promise.withResolvers<Response>();

  const fetched = fakeServer((input) => {
    if (asksFor(input, "composition/command")) return saved.promise;

    if (asksFor(input, "composition")) return Promise.resolve(Response.json(doc));

    return undefined;
  });

  const seen: ReturnType<typeof useClipEditing>[] = [];

  function Editor() {
    seen.push(useClipEditing(item, doc, undefined, false, noop));

    return null;
  }

  await render(createElement(Editor));
  const detach = player.attachComposition(() => undefined);
  player.updateComposition(3, 16 / 9, 1 / 30);
  player.toggleMute();
  const loop = { start: 0.5, end: 2.5 };
  player.setLoop(loop);
  player.seek(1);
  player.play();
  const plays = spyOn(player, "play");
  const states: PlayerState[] = [player.getState()];
  const unsubscribe = player.subscribe(() => states.push(player.getState()));

  return {
    player,
    loop,
    plays,
    states,
    /** Lets `ms` of wall time pass and the next animation frame run. */
    async advance(ms: number) {
      now += ms;
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    },
    async edit(command: ClipCommand) {
      await act(async () => seen.at(-1)!.apply(() => command));

      while (!fetched.mock.calls.some(([input]) => asksFor(input, "composition/command")))
        await act(() => Promise.resolve());
    },
    async answer(response: Response) {
      await act(async () => saved.resolve(response));

      while (seen.at(-1)!.pending) await act(() => Promise.resolve());
    },
    async [Symbol.asyncDispose]() {
      unsubscribe();
      detach();
      plays.mockRestore();
      clock.mockRestore();
      fetched.mockRestore();
      await unmount();
    },
  };
}

test("a volume change on part of a playing film keeps it playing on, through the save", async () => {
  await using ui = await playing("volume-plays");
  await ui.advance(200);
  const before = ui.player.getState().time;
  await ui.edit(volume);
  await ui.advance(200);
  const during = ui.player.getState();
  await ui.answer(Response.json({ ...live, revision: "r2" }));
  await ui.advance(200);
  const after = ui.player.getState();
  const times = ui.states.map((state) => state.time);

  expect([before, during.time, after.time]).toEqual([
    expect.closeTo(1.2, 3),
    expect.closeTo(1.4, 3),
    expect.closeTo(1.6, 3),
  ]);
  expect(times).toEqual(times.toSorted((a, b) => a - b));
  expect(ui.states.filter((state) => state.paused || !state.muted)).toEqual([]);
  expect(ui.plays).not.toHaveBeenCalled();
  expect(ui.player.loop).toBe(ui.loop);
});

test("a trim still pauses the playing film to show the edited frame", async () => {
  await using ui = await playing("trim-pauses");
  await ui.edit(trim);

  expect(ui.player.getState().paused).toBe(true);
});

test("pausing while a volume change saves keeps the film paused once it lands", async () => {
  await using ui = await playing("volume-user-paused");
  await ui.edit(volume);
  ui.player.pause();
  await ui.answer(Response.json({ ...live, revision: "r2" }));

  expect(ui.player.getState().paused).toBe(true);
});

test("a failed volume save leaves the film playing without restarting it", async () => {
  await using ui = await playing("volume-failed");
  await ui.edit(volume);
  await ui.answer(Response.json({ error: "Disk full" }, { status: 500 }));

  expect(ui.player.getState().paused).toBe(false);
  expect(ui.plays).not.toHaveBeenCalled();
});
