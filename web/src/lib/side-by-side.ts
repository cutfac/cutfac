import { Option } from "effect";

import { resolveAnchor } from "../../../src/core/clipSelection.ts";
import { secondsAt, type Composition, type Track } from "../../../src/core/composition.ts";
import type { SelectionAnchor } from "../../../src/core/compositionTime.ts";
import type { Player } from "./player.ts";
import { anchorOf, type Target } from "./target.ts";

const preferred = new WeakSet<Player>();

const starting = new WeakSet<Player>();

export const startingComparison = (player: Player) => starting.has(player);

/** Native presentation timestamps are least likely to land on film frames for these tracks. */
export function comparisonSource(player: Player, track: Track | undefined) {
  if (track && ((track.speed ?? 1) !== 1 || /\.(?:mov|webm)$/i.test(track.src)))
    preferred.add(player);
  else preferred.delete(player);
}

export const prefersDecoder = (player: Player) => preferred.has(player);

export function comparisonAudible(players: readonly Player[]) {
  return players.some((peer) => {
    const { muted, paused } = peer.getState();

    return (
      !muted &&
      !peer.scrubbing &&
      (starting.has(peer) || (!paused && peer.comparison?.players === players))
    );
  });
}

/** Play the panes on one clock with one of them heard. Switching the sound never moves the clock. */
export function syncComparison(
  players: readonly Player[],
  audible: number,
  playing: boolean,
): void {
  const heard = players[audible];
  const pending = playing ? players.filter((player) => player.getState().paused) : [];

  // Mute notifications repaint synchronously, even before the first player starts its clock.
  if (heard) for (const player of pending) starting.add(player);

  try {
    // Unmute first so a handoff never briefly mutes the entire comparison.
    if (heard?.getState().muted) heard.toggleMute();

    for (const player of players) {
      if (player !== heard && !player.getState().muted) player.toggleMute();

      if (!playing && !player.getState().paused) player.pause();
    }

    if (!pending.length) return;
    const order = heard ? [heard, ...pending.filter((p) => p !== heard)] : pending;
    order.sort((a, b) => Number(preferred.has(b)) - Number(preferred.has(a)));
    const epoch = performance.now();

    for (const player of order) player.playComparison(epoch, players);
  } finally {
    for (const player of pending) starting.delete(player);
  }
}

/** Where one video plays side by side, in its own seconds. */
export interface PlayWindow {
  readonly start: number;
  readonly end: number;
}

/**
 * Where each video side by side plays: all from the same start, each to the end of its own take
 * on the part the request pointed at. A take of a different length moved what comes after the
 * part by that much, so a part ends that much later or sooner in it than in the `original`.
 * Without a part, each plays from where the edit shows to its own end.
 */
export function playWindows(
  target: Target,
  durations: ReadonlyArray<number>,
  original: number | undefined,
  selection?: { anchor: SelectionAnchor; films: readonly Composition[] },
): ReadonlyArray<PlayWindow> {
  const { start, end } = target;
  const from = start ?? anchorOf(target) ?? 0;
  const base = original === undefined ? undefined : durations[original];

  return durations.map((duration, i) => {
    const film = selection?.films[i];

    if (selection && film) {
      const { fps, spans } = selection.anchor;
      const resolved = resolveAnchor(film, { fps, spans });

      if (Option.isSome(resolved)) {
        const range = resolved.value.range;

        return {
          start: secondsAt(film.fps, range.from),
          end: end === undefined ? duration : secondsAt(film.fps, range.until),
        };
      }
    }

    const shift = base === undefined ? 0 : duration - base;
    const until = start === undefined || end === undefined ? duration : end + shift;
    const begin = Math.min(from, duration);

    return { start: begin, end: Math.min(Math.max(until, begin), duration) };
  });
}
