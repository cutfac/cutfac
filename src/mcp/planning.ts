import { Effect, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { FilmRowRequest } from "../core/filmRowSchema.ts";
import { IfMatch, ownerOf } from "../core/itemRevision.ts";
import { PlanningChange } from "../core/planning.ts";
import { guardRun, McpRun } from "./runGuard.ts";
import { Id, tool, toolRunner } from "./tool.ts";

const IF_MATCH =
  "To reject stale edits, use get_planning's owner and revision as ifMatch: { owner, planning: revision }.";

const GetPlanning = tool("get_planning", {
  description:
    "Read an item's full planning book: versions, drafts, current version and canvas rows and items. " +
    IF_MATCH,
  parameters: Schema.Struct({ id: Id }),
  readonly: true,
});

const UpdatePlanning = tool("update_planning", {
  description:
    "Apply one atomic planning or storyboard change under the item's planning lock. " +
    "For draft, checkpoint or discard, set expected to the draft token for base, or null if absent. " +
    "For select, expected is the current version id or null. Use fork to copy a version; add row to " +
    "place a new storyboard row, optionally combining cuts from different rows in the supplied plan. " +
    "Use canvas for a batch of operations or canvas-undo to undo a request's canvas edit by feedback id. " +
    "Returns the updated book and revision. " +
    IF_MATCH,
  parameters: Schema.Struct({
    id: Id,
    change: PlanningChange,
    ifMatch: Schema.optionalKey(IfMatch),
  }),
  overwrites: true,
});

const CreateFilmRow = tool("create_film_row", {
  description:
    "Place a storyboard row from the current live composition on the planning canvas. " +
    "Send the production request id, the film revision (get_item.revisions.film), one shot per scene " +
    "in film order with an absolute frame number, and the new row's id and position. " +
    "Stages scene stills, then checks revisions under the film and planning locks before saving. " +
    "Returns the updated book and planning revision. " +
    IF_MATCH,
  parameters: Schema.Struct({ id: Id, ...FilmRowRequest.fields }),
  overwrites: true,
});

export const PlanningToolkit = Toolkit.make(GetPlanning, UpdatePlanning, CreateFilmRow);

const loadPlanningCore = () =>
  Promise.all([import("../core/items.ts"), import("../core/planningFile.ts")]);

export const planningHandlers = PlanningToolkit.toLayer(
  Effect.gen(function* () {
    const run = yield* toolRunner;
    const mcpRun = yield* McpRun;
    const check = guardRun().pipe(Effect.provideService(McpRun, mcpRun));

    return PlanningToolkit.of({
      get_planning: ({ id }) =>
        run(
          Effect.gen(function* () {
            const [{ getItem }, { loadPlanning, planningAnswer }] =
              yield* Effect.promise(loadPlanningCore);

            const item = yield* getItem(id);
            const read = yield* loadPlanning(item);

            return { id: item.id, owner: ownerOf(item), ...planningAnswer(read) };
          }),
        ),

      update_planning: ({ id, change, ifMatch }) =>
        run.write(
          Effect.gen(function* () {
            const [[{ getItem }, planningFile], { workOn }, { changePlanningWithRevision }] =
              yield* Effect.promise(() =>
                Promise.all([
                  loadPlanningCore(),
                  import("../plan.ts"),
                  import("../core/planningStore.ts"),
                ]),
              );

            yield* workOn(id);

            const result = yield* changePlanningWithRevision(id, change, ifMatch).pipe(
              Effect.provideService(planningFile.BeforePlanningCommit, check),
            );

            const item = yield* getItem(id);

            return { id: item.id, owner: ownerOf(item), ...planningFile.planningAnswer(result) };
          }),
        ),

      create_film_row: ({ id, ...request }) =>
        run.write(
          Effect.gen(function* () {
            const [[{ getItem }, planningFile], { workOn }, { deriveFilmRowWithRevision }] =
              yield* Effect.promise(() =>
                Promise.all([
                  loadPlanningCore(),
                  import("../plan.ts"),
                  import("../core/filmRow.ts"),
                ]),
              );

            yield* workOn(id);

            const result = yield* deriveFilmRowWithRevision(id, request).pipe(
              Effect.provideService(planningFile.BeforePlanningCommit, check),
            );

            const item = yield* getItem(id);

            return { id: item.id, owner: ownerOf(item), ...planningFile.planningAnswer(result) };
          }),
        ),
    });
  }),
);
