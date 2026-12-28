import path from "node:path";

import {
  type Crypto,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schedule,
} from "effect";
import type { WebFrameMain } from "electron";

import { newUuid } from "../src/core/crypto.ts";
import { verifyWorkspaceItem } from "../src/core/itemRead.ts";
import { CONFIG_FILE, isWorkspaceRoot } from "../src/core/workspaceRoot.ts";
import {
  ControlError,
  type ControlPresence,
  type ControlShow,
  type ControlState,
  type ControlWorkspace,
} from "../src/desktopControlProtocol.ts";
import { inspect } from "../src/desktopControlSocket.ts";
import { AppState } from "./appState.ts";
import { originOf } from "./boardPages.ts";
import { ControlAccess, type ControlOptions } from "./controlAccess.ts";
import { CONTROL_PRESENCE_CHANNEL, CONTROL_SHOW_CHANNEL } from "./ipc.ts";
import { WorkspaceServer } from "./workspaceServer.ts";

const unavailable = () =>
  new ControlError({
    message: "No active Cutfac workspace is ready. Open a workspace and try again.",
  });

const resolvedRoot = (open: Option.Option<string>) =>
  Option.map(open, (folder) => path.resolve(folder));

export function workspacesForControl(
  found: readonly Pick<ControlWorkspace, "root" | "name">[],
  open: Option.Option<string>,
) {
  const current = resolvedRoot(open);
  const listed = new Map<string, ControlWorkspace>();

  for (const workspace of found) {
    const root = path.resolve(workspace.root);

    if (!listed.has(root))
      listed.set(root, { root, name: workspace.name, active: Option.contains(current, root) });
  }

  if (Option.isSome(current) && !listed.has(current.value)) {
    const root = current.value;
    listed.set(root, { root, name: path.basename(root) || root, active: true });
  }

  return [...listed.values()];
}

const existingWorkspace = Effect.fn("control.existingWorkspace")(
  function* (root: string) {
    const paths = yield* Path.Path;

    if (!paths.isAbsolute(root) || paths.resolve(root) !== root) return false;

    if (!Option.exists(yield* inspect(root), (entry) => entry.isDirectory())) return false;

    const fs = yield* FileSystem.FileSystem;
    const realRoot = yield* fs.realPath(root);

    // macOS exposes temporary directories through /var -> /private/var.
    const macVar =
      process.platform === "darwin" && root.startsWith("/var/") && realRoot === `/private${root}`;

    if (realRoot !== root && !macVar) return false;
    const file = paths.join(root, CONFIG_FILE);

    if (!Option.exists(yield* inspect(file), (entry) => entry.isFile())) return false;

    return (yield* fs.realPath(file)) === paths.join(realRoot, CONFIG_FILE);
  },
  Effect.orElseSucceed(() => false),
);

const board = (app: AppState["Service"], server: WorkspaceServer["Service"]) =>
  Effect.gen(function* () {
    const window = yield* Ref.get(app.window);
    const workspace = yield* Ref.get(app.workspace);
    const active = yield* server.active;

    if (
      Option.isNone(window) ||
      Option.isNone(workspace) ||
      Option.isNone(active) ||
      window.value.isDestroyed() ||
      (yield* Ref.get(app.quitting))
    )
      return yield* unavailable();

    const contents = window.value.webContents;

    if (contents.isDestroyed() || contents.isCrashed()) return yield* unavailable();

    const frame = contents.mainFrame;

    if (
      frame.isDestroyed() ||
      frame.detached ||
      !Option.contains(originOf(frame.url), yield* Ref.get(app.origin)) ||
      URL.parse(frame.url)?.searchParams.get("playback") !== active.value.playbackId
    )
      return yield* unavailable();

    return {
      window: window.value,
      frame,
      playbackId: active.value.playbackId,
      root: path.resolve(workspace.value),
    };
  });

export const reportState = Effect.fn("control.reportState")(function* (
  frame: WebFrameMain | null,
  state: ControlState,
) {
  const app = yield* AppState;
  const current = yield* board(app, yield* WorkspaceServer);

  if (current.frame !== frame || current.root !== state.workspace.root) {
    return yield* Ref.set(app.snapshot, Option.none());
  }

  yield* Ref.set(app.snapshot, Option.some({ frame, state }));
});

const sendPresence = (app: AppState["Service"], server: WorkspaceServer["Service"]) =>
  board(app, server).pipe(
    Effect.flatMap(({ frame, root }) =>
      Effect.flatMap(Ref.get(app.presence), (records) =>
        Effect.try(() =>
          frame.send(
            CONTROL_PRESENCE_CHANNEL,
            records.filter((record) => record.root === root),
          ),
        ),
      ),
    ),
    Effect.ignore,
  );

export const replayPresence = Effect.gen(function* () {
  yield* sendPresence(yield* AppState, yield* WorkspaceServer);
});

export const acknowledgeShow = Effect.fn("control.acknowledgeShow")(function* (
  frame: WebFrameMain | null,
  token: string,
) {
  const pending = yield* Ref.get((yield* AppState).showDelivery);

  if (Option.isSome(pending) && pending.value.frame === frame && pending.value.token === token) {
    yield* Deferred.succeed(pending.value.delivered, undefined);
  }
});

const checkItem = Effect.fn("control.checkItem")(
  function* (root: string, id: string) {
    if (!(yield* isWorkspaceRoot(root))) return yield* unavailable();
    yield* verifyWorkspaceItem(root, id);
  },
  Effect.mapError(
    () => new ControlError({ message: "Could not find that item in the active workspace." }),
  ),
);

const deliver = Effect.fn("control.deliver")(function* (
  app: AppState["Service"],
  frame: WebFrameMain,
  input: ControlShow,
  token: string,
) {
  const delivered = yield* Deferred.make<void>();

  // The socket serializes dispatch, so only one delivery can be outstanding.
  yield* Effect.acquireUseRelease(
    Ref.set(app.showDelivery, Option.some({ frame, token, delivered })),
    () =>
      Effect.try({
        try: () => frame.send(CONTROL_SHOW_CHANNEL, input, token),
        catch: unavailable,
      }).pipe(
        Effect.andThen(Deferred.await(delivered)),
        Effect.timeoutOrElse({
          duration: "1500 millis",
          orElse: () =>
            Effect.fail(
              new ControlError({ message: "The board did not acknowledge show. Try again." }),
            ),
        }),
      ),
    () => Ref.set(app.showDelivery, Option.none()),
  );
});

export const controlLayer = (dir: () => string, options?: ControlOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const app = yield* AppState;
      const server = yield* WorkspaceServer;
      const services = yield* Effect.context<FileSystem.FileSystem | Path.Path | Crypto.Crypto>();

      const ready = Effect.gen(function* () {
        const current = yield* board(app, server);
        const snapshot = yield* Ref.get(app.snapshot);

        if (
          (yield* Ref.get(app.switching)) ||
          current.window.webContents.isLoadingMainFrame() ||
          Option.isNone(snapshot) ||
          snapshot.value.frame !== current.frame ||
          snapshot.value.state.workspace.root !== current.root
        )
          return yield* unavailable();

        return { ...current, state: snapshot.value.state };
      });

      const state = Effect.map(ready, (current) => current.state);
      const currentRoot = Effect.map(Ref.get(app.workspace), resolvedRoot);

      const listWorkspaces = Effect.gen(function* () {
        const found = yield* Effect.flatten(Ref.get(app.listWorkspaces));

        return workspacesForControl(found, yield* Ref.get(app.workspace));
      });

      const switchWorkspace = Effect.fn("controlHost.switchWorkspace")(function* (root: string) {
        if (!(yield* existingWorkspace(root).pipe(Effect.provideContext(services))))
          return yield* new ControlError({
            message: `Expected an existing workspace with ${CONFIG_FILE} and no symbolic links at ${root}.`,
          });

        if (yield* Ref.get(app.switching))
          return yield* new ControlError({ message: "Cutfac is already switching workspaces." });

        if (!Option.contains(yield* currentRoot, root)) {
          const switcher = yield* Ref.get(app.switchWorkspace);

          if (!(yield* switcher(root)))
            return yield* new ControlError({
              message: `Could not switch Cutfac to workspace ${root}.`,
            });
        }

        return yield* state.pipe(
          Effect.filterOrFail((next) => next.workspace.root === root, unavailable),
          Effect.retry(Schedule.spaced("25 millis")),
          Effect.timeoutOrElse({
            duration: "10 seconds",
            orElse: () =>
              Effect.fail(
                new ControlError({
                  message: `Timed out waiting for the Cutfac board to be ready at ${root}.`,
                }),
              ),
          }),
        );
      });

      const show = Effect.fn("control.show")(function* (input: ControlShow) {
        const current = yield* ready;

        if (current.root !== input.root) return yield* unavailable();

        const shouldFocus = input.focus ?? input.id === undefined;

        if (input.id !== undefined) {
          const token = yield* checkItem(current.root, input.id).pipe(
            Effect.andThen(newUuid),
            Effect.provideContext(services),
          );

          const sameBoard = ready.pipe(
            Effect.flatMap((next) =>
              current.frame === next.frame &&
              current.root === next.root &&
              current.playbackId === next.playbackId
                ? Effect.void
                : Effect.fail(unavailable()),
            ),
          );

          yield* sameBoard;
          yield* deliver(app, current.frame, input, token);
          yield* sameBoard;
        }

        if (!shouldFocus) return;

        yield* Effect.try({
          try: () => {
            if (current.window.isMinimized()) current.window.restore();
            current.window.show();
            current.window.focus();
          },
          catch: unavailable,
        });
      });

      const presence = Effect.fn("control.presence")(function* (
        records: readonly ControlPresence[],
      ) {
        const root = yield* currentRoot;

        yield* Ref.set(
          app.presence,
          (yield* Ref.get(app.switching))
            ? []
            : records.filter((record) => Option.contains(root, record.root)),
        );
        yield* sendPresence(app, server);
      });

      return ControlAccess.layer(
        dir(),
        {
          board: board(app, server),
          state,
          listWorkspaces,
          switchWorkspace,
          show,
          presence,
        },
        options,
      );
    }),
  );
