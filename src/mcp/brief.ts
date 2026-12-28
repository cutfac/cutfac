import { Effect } from "effect";
import { Toolkit } from "effect/ai";

import { BRIEF_FILE, BriefPatch } from "../core/briefSchema.ts";
import { Workspace } from "../core/workspace.ts";
import { tool, toolRunner } from "./tool.ts";

const UpdateBrief = tool("update_brief", {
  description:
    "Change the workspace brief (brief.md): what the videos are for, where they go, and the user's own words " +
    "about them. Call it when the user says something that changes these, then tell them what changed in one line. " +
    "What you leave out stays as it is.",
  parameters: BriefPatch,
  overwrites: true,
  idempotent: true,
});

export const BriefToolkit = Toolkit.make(UpdateBrief);

export const briefHandlers = BriefToolkit.toLayer(
  Effect.gen(function* () {
    const run = yield* toolRunner;

    return BriefToolkit.of({
      update_brief: (patch) =>
        run.write(
          Effect.gen(function* () {
            const { updateBrief } = yield* Effect.promise(() => import("../core/brief.ts"));
            const ws = yield* Workspace;
            const brief = yield* updateBrief(patch);

            return { path: yield* ws.abs(BRIEF_FILE), ...brief };
          }),
        ),
    });
  }),
);
