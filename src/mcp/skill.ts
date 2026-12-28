import { Cause, Context, Deferred, Effect, Layer } from "effect";
import { Toolkit } from "effect/ai";

import type { SkillCopy } from "../core/skill.ts";
import { Workspace } from "../core/workspace.ts";
import { tool, toolRunner } from "./tool.ts";

// Absolute paths, so the agent can write a copy without knowing the workspace root.
export const absoluteCopies = Effect.fn("mcpSkill.absoluteCopies")(function* (
  copies: ReadonlyArray<SkillCopy>,
) {
  const ws = yield* Workspace;

  return yield* Effect.forEach(copies, (copy) =>
    Effect.map(ws.abs(copy.path), (path) => ({ ...copy, path })),
  );
});

const GetSkill = tool("get_skill", {
  description:
    "The cutfac skill this version of Cutfac ships, and the workspace's copies of it. The skill is the " +
    "guide to making and editing videos with these tools, so read `markdown` when no copy of it is loaded, " +
    "or when a workspace_overview notice sends you here. " +
    "Missing and outdated copies are replaced on their own; an edited copy is the user's, so change it only with their consent.",
  readonly: true,
});

export const SkillToolkit = Toolkit.make(GetSkill);

export const skillHandlers = SkillToolkit.toLayer(
  Effect.gen(function* () {
    const run = yield* toolRunner;
    const skillSync = yield* SkillSync;

    return SkillToolkit.of({
      get_skill: () =>
        run(
          Effect.gen(function* () {
            yield* skillSync.ready;

            const { BUNDLED_SKILL, skillCopies } = yield* Effect.promise(
              () => import("../core/skill.ts"),
            );

            const copies = yield* skillCopies();

            return { markdown: BUNDLED_SKILL.markdown, copies: yield* absoluteCopies(copies) };
          }),
        ),
    });
  }),
);

/**
 * Gives a workspace made by an earlier version the current skill when the session binds to it,
 * so the agent reads it from its first task. A copy that could not be written shows up in
 * workspace_overview's notices instead, and serving goes on.
 */
export const syncWorkspaceSkill = Effect.gen(function* () {
  const { isStale, syncSkill } = yield* Effect.promise(() => import("../core/skill.ts"));
  const copies = yield* syncSkill();

  yield* Effect.forEach(
    copies.filter(isStale),
    (copy) => Effect.logInfo(`Wrote the cutfac skill to ${copy.path}`),
    { discard: true },
  );
}).pipe(Effect.catchTag("WorkspaceError", (error) => Effect.logWarning(error.message)));

export class SkillSync extends Context.Service<
  SkillSync,
  { readonly ready: Effect.Effect<void> }
>()("cutfac/mcp/SkillSync") {
  static readonly layer = Layer.effect(
    SkillSync,
    Effect.gen(function* () {
      const done = yield* Deferred.make<void>();

      yield* Effect.forkScoped(
        syncWorkspaceSkill.pipe(
          Effect.tapCause((cause) =>
            Effect.logWarning("Could not sync the cutfac skill", Cause.pretty(cause)),
          ),
          Effect.ensuring(Deferred.succeed(done, undefined)),
        ),
      );

      return SkillSync.of({ ready: Deferred.await(done) });
    }),
  );
}
