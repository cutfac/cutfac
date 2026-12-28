import { Effect, Option } from "effect";
import { Toolkit } from "effect/ai";

import { Workspace } from "../core/workspace.ts";
import { SkillSync, absoluteCopies } from "./skill.ts";
import { tool, toolRunner } from "./tool.ts";

const countBy = <A>(values: ReadonlyArray<A>, key: (value: A) => string) => {
  const counts = new Map<string, number>();

  for (const value of values) counts.set(key(value), (counts.get(key(value)) ?? 0) + 1);

  return Object.fromEntries(counts);
};

const WorkspaceOverview = tool("workspace_overview", {
  description:
    "Call alongside get_skill at the start of a session. Returns the workspace config, the paths of " +
    "brief.md and about.md, what was learned for it, item counts by status, formats, and open feedback " +
    "counts. `notices` lists problems to fix before the task. For the items themselves call list_items; " +
    "for one format, get_format.",
  readonly: true,
});

export const OverviewToolkit = Toolkit.make(WorkspaceOverview);

export const overviewHandlers = OverviewToolkit.toLayer(
  Effect.gen(function* () {
    const run = yield* toolRunner;
    const skillSync = yield* SkillSync;

    return OverviewToolkit.of({
      workspace_overview: () =>
        run(
          Effect.gen(function* () {
            yield* skillSync.ready;

            const [
              { ABOUT_FILE },
              { agentVersionNotices },
              { BRIEF_FILE, briefNotices, readBrief },
              { movedRuleNotices },
              { awaitsDecision },
              { listItems, openFeedback },
              { learnNotices, listLearned },
              { formatNotices, readFormats },
              { mcpNotices },
              { skillCopies, skillNotices },
              { trustNotices },
              { freeVersionNote, planStatus },
            ] = yield* Effect.promise(() =>
              Promise.all([
                import("../core/about.ts"),
                import("../core/agentVersion.ts"),
                import("../core/brief.ts"),
                import("../core/claudeRules.ts"),
                import("../core/editVariants.ts"),
                import("../core/items.ts"),
                import("../core/learn.ts"),
                import("../core/library.ts"),
                import("../core/mcpApprovals.ts"),
                import("../core/skill.ts"),
                import("../core/workspaceTrust.ts"),
                import("../plan.ts"),
              ]),
            );

            const ws = yield* Workspace;

            const [items, { formats, unreadable }, feedback, copies, learned, plan, brief] =
              yield* Effect.all(
                [
                  listItems(),
                  readFormats(),
                  openFeedback(),
                  skillCopies(),
                  listLearned(),
                  planStatus(),
                  readBrief(),
                ],
                { concurrency: "unbounded" },
              );

            const briefPath = yield* ws.abs(BRIEF_FILE);
            const about = yield* ws.abs(ABOUT_FILE);

            return {
              root: ws.root,
              config: ws.config,
              items: countBy(items, (item) => item.doc.status),
              formats: formats.map((format) => ({ id: format.id, title: format.doc.title })),
              brief: briefPath,
              about,
              learned: yield* Effect.forEach(learned, (entry) =>
                Effect.map(ws.abs(entry.dir), (absDir) => ({
                  id: entry.id,
                  kind: entry.doc.kind,
                  title: entry.doc.title,
                  absDir,
                  unread: entry.unread,
                })),
              ),
              openFeedback: feedback.length,
              awaitingDecision: items.flatMap((item) => item.doc.feedback.filter(awaitsDecision))
                .length,
              notices: [
                ...skillNotices(yield* absoluteCopies(copies)),
                ...briefNotices(brief, briefPath),
                ...learnNotices(learned, about),
                ...formatNotices(unreadable),
                ...(yield* movedRuleNotices(formats)),
                ...(yield* agentVersionNotices()),
                ...(yield* trustNotices()),
                ...(yield* mcpNotices()),
              ],
              freeVersion: Option.getOrUndefined(freeVersionNote(plan)),
            };
          }),
        ),
    });
  }),
);
