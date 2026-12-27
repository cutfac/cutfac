import { Effect, Option, Ref } from "effect";
import type { WebContentsDidStartNavigationEventParams } from "electron";

import { AppState } from "./appState.ts";
import { Downloads } from "./downloads.ts";

const revokeDownloads = Effect.flatMap(Downloads, (downloads) => downloads.revoke);

export const changingWorkspace = <A, E, R>(action: Effect.Effect<A, E, R>) =>
  Effect.flatMap(AppState, ({ switching, snapshot, presence, clearPresence }) =>
    Ref.set(switching, true).pipe(
      Effect.andThen(Ref.set(snapshot, Option.none())),
      Effect.andThen(Ref.set(presence, [])),
      Effect.andThen(Effect.flatten(Ref.get(clearPresence))),
      Effect.andThen(revokeDownloads),
      Effect.andThen(action),
      Effect.ensuring(Ref.set(switching, false)),
    ),
  );

interface DocumentEvents {
  on(
    event: "did-start-navigation",
    listener: (details: WebContentsDidStartNavigationEventParams) => void,
  ): void;
  on(event: "did-navigate" | "render-process-gone" | "destroyed", listener: () => void): void;
}

export function watchDownloadDocument(
  contents: DocumentEvents,
  run: (effect: typeof revokeDownloads) => void,
) {
  const revoke = () => run(revokeDownloads);

  contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) revoke();
  });
  contents.on("did-navigate", revoke);
  contents.on("render-process-gone", revoke);
  contents.on("destroyed", revoke);
}
