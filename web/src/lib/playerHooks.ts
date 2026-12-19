import { useSyncExternalStore } from "react";

import type { Player } from "./player.ts";
import type { PlayerState } from "./playerState.ts";

/**
 * Read one value from the player. `select` must return a primitive, so a component re-renders
 * only when that value changes rather than on every frame.
 */
export function usePlayer<T extends number | boolean | undefined>(
  player: Player,
  select: (state: PlayerState) => T,
): T {
  return useSyncExternalStore(player.subscribe, () => select(player.getState()));
}

export function useWaitingForFrame(player: Player, src: string | undefined) {
  return usePlayer(player, (state) => src !== undefined && state.settledSrc !== src);
}
