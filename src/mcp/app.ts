import { Effect, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { Conflict, InvalidRequest } from "../core/errors.ts";
import { Workspace } from "../core/workspace.ts";
import {
  listWorkspacesControl,
  readControl,
  showControl,
  switchWorkspaceControl,
} from "../desktopControl.ts";
import { type ControlError, ControlSwitchWorkspace } from "../desktopControlProtocol.ts";
import { ComposeMemory } from "./composeMemory.ts";
import { McpSession } from "./session.ts";
import { syncWorkspaceSkill } from "./skill.ts";
import { describe, Id, tool, toolRunner } from "./tool.ts";

const GetAppState = tool("get_app_state", {
  description:
    "Read the matching Cutfac desktop workspace, open item tabs and focused item, including its playhead (seconds or null) and selection (time range, cuts, canvas items or null). Read selection.pointers for frame regions and times the user pointed at, including staged item pointers.",
  readonly: true,
});

const Show = tool("show", {
  description:
    "Navigate Cutfac Desktop to an existing item and optionally seek to time in seconds. With id, navigation stays in the background unless focus is true. Without id, Cutfac comes to the front unless focus is false. Only foreground Cutfac when the user explicitly asks to see or open it. The result confirms delivery, not playback.",
  parameters: Schema.Struct({
    id: Schema.optionalKey(Id),
    time: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
    focus: Schema.optionalKey(
      Schema.Boolean.annotate(
        describe("Bring Cutfac to the front. Defaults to false with id and true without id."),
      ),
    ),
  }),
});

const ListWorkspaces = tool("list_workspaces", {
  description:
    "List known Cutfac workspaces and show which one is currently active in Cutfac Desktop.",
  readonly: true,
});

const SwitchWorkspace = tool("switch_workspace", {
  description:
    "Switch Cutfac Desktop to an existing workspace root and rebind a desktop-derived session to that workspace. Pinned sessions (--workspace or workspace cwd) refuse rebinding.",
  parameters: Schema.Struct({
    root: Schema.String.annotate(describe("absolute path to an existing Cutfac workspace folder")),
  }),
});

export const AppToolkit = Toolkit.make(GetAppState, Show, ListWorkspaces, SwitchWorkspace);

const unavailable = (error: ControlError) => new InvalidRequest({ message: error.message });

const decodeSwitch = Schema.decodeEffect(ControlSwitchWorkspace, { onExcessProperty: "error" });

export const appHandlers = AppToolkit.toLayer(
  Effect.gen(function* () {
    const session = yield* McpSession;
    const composeMemory = yield* ComposeMemory;
    const run = yield* toolRunner;

    const state = Effect.flatMap(session.clientMeta, (meta) => readControl(false, meta)).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap(session.observe),
    );

    return AppToolkit.of({
      get_app_state: () => run.app(state),
      show: (input) =>
        run.app(
          Effect.gen(function* () {
            const { getItem } = yield* Effect.promise(() => import("../core/items.ts"));
            const { root } = yield* Workspace;
            yield* state;

            if (input.time !== undefined && input.id === undefined) {
              return yield* new InvalidRequest({
                message: "To seek, pass an item id with time in seconds.",
              });
            }

            if (input.id !== undefined) yield* getItem(input.id);

            const shown = yield* showControl({ ...input, root }, yield* session.clientMeta).pipe(
              Effect.mapError(unavailable),
            );

            return yield* session.observe(shown);
          }),
        ),
      list_workspaces: () =>
        run.app(
          Effect.gen(function* () {
            const workspaces = yield* listWorkspacesControl(yield* session.clientMeta).pipe(
              Effect.mapError(unavailable),
            );

            return { workspaces };
          }),
        ),
      switch_workspace: (input) =>
        run
          .app(
            Effect.gen(function* () {
              const { root: currentRoot } = yield* Workspace;

              if (!session.canRebind) {
                return yield* new Conflict({
                  message: `This session is pinned to ${currentRoot} and cannot switch workspaces. Start a new session without --workspace and outside a workspace folder to switch workspaces.`,
                });
              }

              const valid = yield* decodeSwitch({ root: input.root }).pipe(
                Effect.mapError(
                  () =>
                    new InvalidRequest({
                      message: "Pass an absolute path to an existing Cutfac workspace folder.",
                    }),
                ),
              );

              const switched = yield* switchWorkspaceControl(
                valid.root,
                yield* session.clientMeta,
              ).pipe(Effect.mapError(unavailable));

              if (switched.workspace.root !== currentRoot) {
                const opened = yield* session.rebind(switched.workspace.root).pipe(
                  Effect.tap(() => composeMemory.clear),
                  Effect.uninterruptible,
                );

                yield* syncWorkspaceSkill.pipe(Effect.provideService(Workspace, opened));
              }

              return yield* session.observe(switched);
            }),
          )
          .pipe(session.withSwitchLock),
    });
  }),
);
