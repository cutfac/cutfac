export const PLAYBACK_SCHEME = "cutfac-playback";

export const isPlaybackInfo = (path: string) =>
  path === "/api/item" || path === "/api/item/preview";
