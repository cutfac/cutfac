import { Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { Command, Flag } from "effect/cli";

import { envVar } from "./core/env.ts";
import { InvalidRequest } from "./core/errors.ts";
import type { RunToken } from "./core/runOwnership.ts";

const decodeRun = (value: Option.Option<string>) =>
  Option.isNone(value)
    ? Effect.succeed(Option.none<RunToken>())
    : Effect.promise(() => import("./core/runOwnership.ts")).pipe(
        Effect.flatMap(({ RunTokenJson }) => Schema.decodeEffect(RunTokenJson)(value.value)),
        Effect.mapError(() => new InvalidRequest({ message: "Invalid --run token" })),
        Effect.asSome,
      );

const resolveWorkspace = Effect.fn("mcp.resolveWorkspace")(function* (
  workspace: Option.Option<string>,
  run: boolean,
  agent: Option.Option<string>,
) {
  if (Option.isSome(workspace)) {
    const fs = yield* FileSystem.FileSystem;
    const dir = workspace.value;

    if (
      dir === "" ||
      !(yield* fs.stat(dir).pipe(
        Effect.map((stat) => stat.type === "Directory"),
        Effect.orElseSucceed(() => false),
      ))
    ) {
      return yield* new InvalidRequest({ message: `Invalid --workspace folder: ${dir}` });
    }

    return { dir, desktop: false };
  }

  if (run) return { dir: ".", desktop: false };

  const { findRoot, isWorkspaceRoot } = yield* Effect.promise(
    () => import("./core/workspaceRoot.ts"),
  );

  const cwd = yield* findRoot(".");

  if (Option.isSome(cwd)) return { dir: cwd.value, desktop: false };

  const { readControl } = yield* Effect.promise(() => import("./desktopControl.ts"));

  const {
    workspace: { root },
  } = yield* readControl(true, Option.isSome(agent) ? { agent: agent.value } : undefined);

  const path = yield* Path.Path;

  if (path.resolve(root) !== root || !(yield* isWorkspaceRoot(root))) {
    return yield* new InvalidRequest({
      message: `Open a valid workspace in Cutfac and reconnect. Not a workspace root: ${root}`,
    });
  }

  return { dir: root, desktop: true };
});

export const mcpCommand = Command.make(
  "mcp",
  {
    workspace: Flag.String("workspace").pipe(
      Flag.withDescription(
        "Workspace folder or subfolder (default: current workspace, then desktop)",
      ),
      Flag.optional,
    ),
    agent: Flag.String("agent").pipe(
      Flag.withDescription("Agent name for desktop presence"),
      Flag.optional,
    ),
    run: Flag.String("run").pipe(
      Flag.withDescription("Run token from the board's agent run"),
      Flag.optional,
    ),
    noFeedback: Flag.Boolean("no-feedback").pipe(
      Flag.withDescription(
        "Omit send_feedback_to_cutfac when the client cannot enforce per-call consent",
      ),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("cli.mcp")(function* ({ workspace, run, noFeedback, agent }) {
    const token = yield* decodeRun(run);
    const board = Option.contains(yield* envVar("CUTFAC_ACP_BOARD"), "1");
    const external = Option.isNone(token);

    if (board && external) {
      return yield* new InvalidRequest({
        message: "Use the MCP server supplied by the board. A board launch requires --run.",
      });
    }

    const { dir, desktop } = yield* resolveWorkspace(workspace, !external, agent);

    const [{ Workspace }, { RenderStdio }, { McpRun }, Mcp, presence] = yield* Effect.promise(() =>
      Promise.all([
        import("./core/workspace.ts"),
        import("./mcp/renderStdio.ts"),
        import("./mcp/runGuard.ts"),
        import("./mcp/server.ts"),
        external ? import("./mcp/session.ts") : undefined,
      ]),
    );

    const feedback = !board && !noFeedback && !Option.contains(agent, "antigravity");
    const server = Mcp.makeMcpLayer({ feedback, external });

    const session =
      presence !== undefined
        ? server.pipe(Layer.provide(presence.sessionLayer(agent, desktop, dir)))
        : server;

    return yield* Layer.launch(
      session.pipe(Layer.provide([RenderStdio.layer, McpRun.layer(token), Workspace.layer(dir)])),
    );
  }),
).pipe(Command.withDescription("Run the MCP server over stdio for connected agents"));
