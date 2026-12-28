import {
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Result,
  Schema,
  Scope,
  ScopedRef,
  Semaphore,
  Stdio,
  Stream,
  SynchronizedRef,
  type Types,
} from "effect";

import { Conflict, InvalidRequest, type WorkspaceError } from "../core/errors.ts";
import { Workspace, type WorkspaceService } from "../core/workspace.ts";
import * as Desktop from "../desktopControl.ts";
import {
  type ControlClientMeta,
  ControlItemId,
  type ControlPresence,
  ControlPresenceClientInfo,
  type ControlState,
} from "../desktopControlProtocol.ts";
import type { McpRenders } from "./renderJobs.ts";

export interface ToolActivity {
  readonly activity?: string | undefined;
  readonly itemId?: string | undefined;
}

const activities = new Map<string, { label: string; target?: "id" | "item" }>([
  ["compose", { label: "Editing composition", target: "id" }],
  ["render", { label: "Rendering", target: "id" }],
  ["update_planning", { label: "Updating planning", target: "id" }],
  ["create_film_row", { label: "Updating planning", target: "id" }],
  ["get_planning", { label: "Reading planning", target: "id" }],
  ["import_local_media", { label: "Importing media", target: "id" }],
  ["add_video_reference", { label: "Importing media", target: "id" }],
  ["create_item", { label: "Creating video", target: "id" }],
  ["update_item", { label: "Updating video", target: "id" }],
  ["get_item", { label: "Inspecting video", target: "id" }],
  ["list_items", { label: "Listing videos" }],
  ["undo_item", { label: "Undoing edit", target: "id" }],
  ["redo_item", { label: "Redoing edit", target: "id" }],
  ["save_variant", { label: "Saving variant", target: "item" }],
  ["pick_variant", { label: "Picking variant", target: "item" }],
  ["preview_variant_merge", { label: "Previewing merge", target: "item" }],
  ["merge_variant", { label: "Merging variant", target: "item" }],
  ["restore_edit", { label: "Restoring edit", target: "item" }],
  ["verify_item", { label: "Verifying video", target: "id" }],
  ["review_media", { label: "Reviewing media", target: "id" }],
  ["check_style_frames", { label: "Checking style frames", target: "id" }],
  ["resolve_feedback", { label: "Resolving feedback", target: "item" }],
  ["list_open_feedback", { label: "Checking feedback" }],
  ["update_brief", { label: "Updating brief" }],
  ["learn", { label: "Updating project notes" }],
  ["list_formats", { label: "Listing formats" }],
  ["get_format", { label: "Inspecting format" }],
  ["save_format", { label: "Saving format" }],
  ["check_format", { label: "Checking format" }],
  ["workspace_overview", { label: "Reading workspace" }],
  ["get_skill", { label: "Loading guide" }],
  ["get_app_state", { label: "Checking app state" }],
  ["list_workspaces", { label: "Listing workspaces" }],
  ["switch_workspace", { label: "Switching workspace" }],
  ["show", { label: "Showing in Cutfac", target: "id" }],
  ["send_feedback_to_cutfac", { label: "Sending feedback" }],
]);

const readTarget = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.optionalKey(Schema.String), item: Schema.optionalKey(Schema.String) }),
);

const readItemId = Schema.decodeOption(ControlItemId);

export function toolActivity(
  toolName: string,
  payload: Parameters<typeof readTarget>[0],
): ToolActivity {
  const { label: activity, target } = activities.get(toolName) ?? { label: "Working" };

  if (target === undefined) return { activity };

  const itemId = readTarget(payload).pipe(
    Option.flatMap((fields) => Option.fromUndefinedOr(fields[target])),
    Option.flatMap(readItemId),
  );

  return Option.isSome(itemId) ? { activity, itemId: itemId.value } : { activity };
}

const mismatchError = (root: string, active: string) =>
  new Conflict({
    message: `This session is bound to ${root}, but Cutfac is active in ${active}. Switch back to the bound workspace or reconnect in a new session.`,
  });

export const matchingState = (root: string, state: ControlState) =>
  root === state.workspace.root
    ? Effect.succeed(state)
    : Effect.fail(mismatchError(root, state.workspace.root));

type RenderLookup = Effect.Effect<McpRenders["Service"], Conflict, Workspace>;

export const McpSession = Context.Reference<{
  readonly check: Effect.Effect<void, Conflict, Workspace>;
  readonly observe: (state: ControlState) => Effect.Effect<ControlState, Conflict>;
  readonly clientMeta: Effect.Effect<ControlClientMeta | undefined>;
  readonly track: <A, E, R>(
    info: ToolActivity,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly workspace: Effect.Effect<Option.Option<WorkspaceService>>;
  readonly renders: Effect.Effect<
    RenderLookup,
    never,
    Scope.Scope | Layer.Services<typeof McpRenders.layer>
  >;
  readonly withSwitchLock: Semaphore.Semaphore["withPermit"];
  readonly canRebind: boolean;
  readonly rebind: (
    nextRoot: string,
  ) => Effect.Effect<WorkspaceService, Conflict | InvalidRequest | WorkspaceError>;
}>("cutfac/mcp/Session", {
  defaultValue: () => ({
    check: Effect.void,
    observe: Effect.succeed,
    clientMeta: Effect.undefined,
    track: (_info, effect) => effect,
    workspace: Effect.succeedNone,
    renders: Effect.flatMap(Effect.scope, makeWorkspaceRenders),
    withSwitchLock: (effect) => effect,
    canRebind: false,
    rebind: (nextRoot) =>
      Effect.fail(
        new Conflict({ message: `This session cannot switch workspaces to ${nextRoot}.` }),
      ),
  }),
});

const initialize = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.Literal("initialize"),
      params: Schema.Struct({ clientInfo: ControlPresenceClientInfo }),
    }),
  ),
);

type ActivityFields = Pick<ControlPresence, "activity" | "itemId">;

interface SessionActivity {
  readonly identity: Option.Option<typeof ControlPresenceClientInfo.Type>;
  readonly nextId: number;
  readonly active: readonly (ActivityFields & { readonly id: number })[];
  readonly closed: boolean;
}

const activityFields = ({ activity, itemId }: ToolActivity = {}) => {
  const fields: Types.Mutable<ActivityFields> = {};

  if (activity !== undefined && activity !== "") fields.activity = activity;

  if (itemId !== undefined && itemId !== "") fields.itemId = itemId;

  return fields;
};

const makeWorkspaceRenders = Effect.fnUntraced(function* (scope: Scope.Scope) {
  const services = yield* Effect.context<Layer.Services<typeof McpRenders.layer>>();

  return yield* Effect.cached(
    Effect.gen(function* () {
      const jobs = yield* Effect.promise(() => import("./renderJobs.ts"));
      const built = yield* Layer.buildWithScope(Layer.fresh(jobs.McpRenders.layer), scope);

      return Context.get(built, jobs.McpRenders);
    }).pipe(Effect.setContext(services), Effect.uninterruptible),
  );
});

export const sessionLayer = (agent: Option.Option<string>, desktop: boolean, dir: string) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const initialWorkspace = yield* Workspace;

      if (desktop && initialWorkspace.root !== dir) {
        return yield* new InvalidRequest({
          message: `Cutfac workspace ${dir} changed. Reconnect to try again.`,
        });
      }

      const services = yield* Effect.context<
        | Effect.Services<ReturnType<typeof Desktop.readControl>>
        | Layer.Services<ReturnType<typeof Workspace.layer>>
        | Layer.Services<typeof McpRenders.layer>
      >();

      const bind = Effect.fnUntraced(function* (workspace: WorkspaceService) {
        const renders = yield* makeWorkspaceRenders(yield* Effect.scope).pipe(
          Effect.provideContext(Context.add(services, Workspace, workspace)),
        );

        return { workspace, renders };
      });

      const binding = yield* ScopedRef.fromAcquire(bind(initialWorkspace));
      const workspace = Effect.map(ScopedRef.get(binding), (current) => current.workspace);
      const currentRoot = Effect.map(workspace, (ws) => ws.root);
      const switchLock = yield* Semaphore.make(1);
      const mismatch = yield* Ref.make(Option.none<string>());

      const currentBinding = Effect.gen(function* () {
        const current = yield* ScopedRef.get(binding);

        if (current.workspace !== (yield* Workspace)) {
          return yield* new Conflict({
            message: "The workspace changed during this call. Check get_app_state and try again.",
          });
        }

        return current;
      });

      const activity = yield* SynchronizedRef.make<SessionActivity>({
        identity: Option.none(),
        nextId: 0,
        active: [],
        closed: false,
      });

      const clientMeta = SynchronizedRef.get(activity).pipe(
        Effect.map(({ identity }) => {
          if (Option.isNone(agent) && Option.isNone(identity)) return undefined;

          const meta: Types.Mutable<ControlClientMeta> = {};

          if (Option.isSome(agent)) meta.agent = agent.value;

          if (Option.isSome(identity)) meta.client = identity.value;

          return meta;
        }),
      );

      const observe = Effect.fn("McpSession.observe")(function* (state: ControlState) {
        const root = yield* currentRoot;

        if (desktop) {
          const active = state.workspace.root;
          yield* Ref.set(mismatch, active === root ? Option.none() : Option.some(active));
        }

        return yield* matchingState(root, state);
      });

      const check = desktop
        ? Effect.gen(function* () {
            const read = yield* Desktop.readControl(false, yield* clientMeta).pipe(
              Effect.provideContext(services),
              Effect.result,
            );

            const { workspace: bound } = yield* currentBinding;

            if (Result.isSuccess(read)) return yield* Effect.asVoid(observe(read.success));

            const { root } = bound;
            const observed = yield* Ref.get(mismatch);

            if (Option.isSome(observed)) return yield* mismatchError(root, observed.value);

            if (read.failure.unavailable === true) return;

            return yield* new Conflict({
              message: `This session is bound to ${root}, and Cutfac Desktop is not ready on that workspace (${read.failure.message}). Switch back to the bound workspace or reconnect in a new session.`,
            });
          })
        : Effect.void;

      const scope = yield* Scope.fork(yield* Effect.scope);
      const publish = yield* Scope.provide(Desktop.makePresence, scope);

      const change = (update: (last: SessionActivity) => SessionActivity) =>
        SynchronizedRef.getAndUpdateEffect(activity, (last) =>
          Effect.gen(function* () {
            if (last.closed) return last;
            const next = update(last);

            if (Option.isNone(next.identity)) return next;
            const clientInfo = next.identity.value;
            const top = next.active.at(-1);

            yield* publish({
              root: yield* currentRoot,
              agent: Option.getOrElse(agent, () => clientInfo.name),
              clientInfo,
              working: top !== undefined,
              ...activityFields(top),
            });

            return next;
          }),
        );

      const rebind = Effect.fn("McpSession.rebind")(function* (nextRoot: string) {
        if (!desktop) {
          return yield* new Conflict({
            message: `This session is pinned to ${yield* currentRoot} (started via --workspace or inside a workspace folder) and cannot switch workspaces. Start a new session outside a workspace folder without --workspace to switch workspaces.`,
          });
        }

        const built = yield* Layer.build(Workspace.layer(nextRoot)).pipe(
          Effect.scoped,
          Effect.provideContext(services),
        );

        const opened = Context.get(built, Workspace);

        if (opened.root !== nextRoot) {
          return yield* new InvalidRequest({
            message: `Cutfac workspace ${nextRoot} changed. Reconnect to try again.`,
          });
        }

        yield* ScopedRef.set(binding, bind(opened));
        yield* Ref.set(mismatch, Option.none());
        yield* change((last) => last);

        return opened;
      });

      const track = <A, E, R>(info: ToolActivity, effect: Effect.Effect<A, E, R>) =>
        Effect.acquireUseRelease(
          change((last) => ({
            ...last,
            nextId: last.nextId + 1,
            active: [...last.active, { id: last.nextId, ...activityFields(info) }],
          })).pipe(Effect.map(({ nextId }) => nextId)),
          () => effect,
          (id) =>
            change((last) => ({ ...last, active: last.active.filter((call) => call.id !== id) })),
        );

      const stdio = yield* Stdio.Stdio;

      const stdin = stdio.stdin.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.tap((line) => {
          if (!line.includes("initialize")) return Effect.void;
          const request = initialize(line);

          if (Option.isNone(request)) return Effect.void;

          return change((last) => ({
            ...last,
            identity: Option.some(request.value.params.clientInfo),
          }));
        }),
        Stream.map((line) => `${line}\n`),
        Stream.encodeText,
        // RPC drains active calls after EOF; their finalizers must not reconnect.
        Stream.ensuring(
          Effect.andThen(
            SynchronizedRef.update(activity, (last) => ({ ...last, closed: true })),
            Scope.close(scope, Exit.void),
          ),
        ),
      );

      return Context.make(McpSession, {
        check,
        observe,
        clientMeta,
        track,
        workspace: Effect.asSome(workspace),
        renders: Effect.succeed(Effect.flatMap(currentBinding, (current) => current.renders)),
        withSwitchLock: switchLock.withPermit,
        canRebind: desktop,
        rebind,
      }).pipe(Context.add(Stdio.Stdio, Stdio.make({ ...stdio, stdin })));
    }),
  );
