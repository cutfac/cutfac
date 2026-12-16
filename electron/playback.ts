import { Effect } from "effect";
import type { ProtocolRequest } from "electron";

import { isPlaybackInfo, PLAYBACK_SCHEME } from "../src/playback.ts";

interface PlaybackTarget {
  readonly url: string;
  readonly playbackId: string;
}

export const playbackRequest = Effect.fn("board.playbackRequest")(function* (
  request: Request & Pick<ProtocolRequest, "initiatorOrigin">,
  origin: string,
  active: PlaybackTarget,
  read: (url: string, init: RequestInit) => Promise<Response>,
) {
  const url = new URL(request.url);

  if (
    request.method !== "GET" ||
    !origin ||
    request.initiatorOrigin !== origin ||
    url.protocol !== `${PLAYBACK_SCHEME}:` ||
    url.host !== active.playbackId ||
    !(url.pathname.startsWith("/files/") || isPlaybackInfo(url.pathname))
  )
    return new Response(null, { status: 403 });

  const target = new URL(active.url);
  target.pathname = url.pathname;
  target.search = url.search;
  const range = request.headers.get("range");

  const response = yield* Effect.tryPromise(() =>
    read(target.href, {
      signal: request.signal,
      redirect: "error",
      headers: range ? { range } : {},
    }),
  ).pipe(Effect.orElseSucceed(() => new Response(null, { status: 502 })));

  // Electron relays the original session.fetch response natively, including cancellation on seek.
  response.headers.set("access-control-allow-origin", origin);

  return response;
});
