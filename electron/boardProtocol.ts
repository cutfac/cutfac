import { pathToFileURL } from "node:url";

import { Effect, FileSystem, Option, Ref } from "effect";
import { net, protocol, session } from "electron";

import { PLAYBACK_SCHEME } from "../src/playback.ts";
import { AppState } from "./appState.ts";
import { boardFile, SCHEME } from "./boardPages.ts";
import { playbackRequest } from "./playback.ts";
import { runInMain } from "./runtime.ts";
import { WorkspaceServer } from "./workspaceServer.ts";

/** Before the app is ready: lets the board's scheme keep storage and fetch like a web origin. */
export function registerBoardScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
    {
      scheme: PLAYBACK_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

const notFound = () => new Response(null, { status: 404 });

const respond = (root: string, url: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = boardFile(root, url);

    if (Option.isNone(file)) return notFound();

    const info = yield* Effect.option(fs.stat(file.value));

    if (Option.isNone(info) || info.value.type !== "File") return notFound();

    return yield* Effect.promise(() => net.fetch(pathToFileURL(file.value).href));
  });

export function serveBoard(root: string): void {
  protocol.handle(SCHEME, (request) => runInMain(respond(root, request.url)));
}

export function servePlayback(): void {
  // A separate Chromium network context keeps the board's open streams out of the player's pool.
  const playback = session.fromPartition("cutfac-playback", { cache: false });

  const serve = Effect.fn("board.playback")(function* (request: Request) {
    const state = yield* AppState;
    const origin = yield* Ref.get(state.origin);
    const current = yield* (yield* WorkspaceServer).active;

    if (Option.isNone(current)) return notFound();

    return yield* playbackRequest(request, origin, current.value, (url, init) =>
      playback.fetch(url, init),
    );
  });

  protocol.handle(PLAYBACK_SCHEME, (request) => runInMain(serve(request)));
}
