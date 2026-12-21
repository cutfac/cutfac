import { Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { agentBin } from "../core/agentCommand.ts";
import { RunRegistry } from "../core/agentRun.ts";
import { EditMaterial } from "../core/editMaterial.ts";
import { buildEditPrompt } from "../core/editPrompt.ts";
import { approveEdit, pickVariant, resolveEditWithCanvas, restoreBefore } from "../core/edits.ts";
import { pruneVersions } from "../core/editVariants.ts";
import { cancelWaiting, rewordWaiting } from "../core/editWaiting.ts";
import { Conflict, InvalidRequest } from "../core/errors.ts";
import { IfMatch } from "../core/itemRevision.ts";
import { type Item, addFeedback, checkItem, findFeedback, getItem } from "../core/items.ts";
import { runIsLive } from "../core/runOwnership.ts";
import { nextQueued } from "../core/runQueue.ts";
import { AgentChoice, AgentName, Delivery, FeedbackInput, ModelSettings } from "../core/schema.ts";
import {
  type VariantMergeOptions,
  applyVariantMerge,
  previewVariantMerge,
} from "../core/variantApply.ts";
import { PartRange, PartSide } from "../core/variantMergeSchema.ts";
import { Workspace } from "../core/workspace.ts";
import { requireTrust } from "../core/workspaceTrust.ts";
import { workOn } from "../plan.ts";
import { trackUsage } from "../usageStats.ts";
import { defaultAgent } from "./agents.ts";
import { sendEdit } from "./dispatch.ts";
import { itemDetail } from "./items.ts";
import { json, queryId, withId } from "./respond.ts";
import { runStream } from "./runStream.ts";

const FeedbackQuery = Schema.Struct({
  id: Schema.NonEmptyString,
  feedbackId: Schema.NonEmptyString,
});

const Revisions = { ifMatch: Schema.optional(IfMatch) };

/** The revisions a write was made from, read beside the other fields of its body. */
const RevisionBody = Schema.Struct(Revisions);

const FeedbackRef = Schema.Struct({ feedbackId: Schema.NonEmptyString, ...Revisions });

/** `file` and `revision`: the take the user saw, which a newer one under the same id is not. */
const PickBody = Schema.Struct({
  feedbackId: Schema.NonEmptyString,
  variantId: Schema.NonEmptyString,
  file: Schema.optional(Schema.NonEmptyString),
  revision: Schema.optional(Schema.NonEmptyString),
  ...Revisions,
});

const MergePreviewBody = Schema.Struct({
  feedbackId: Schema.NonEmptyString,
  variantId: Schema.NonEmptyString,
  range: Schema.optional(PartRange),
  choices: Schema.optional(Schema.Record(Schema.String, PartSide)),
  split: Schema.optional(Schema.Boolean),
});

const MergeApplyBody = Schema.Struct({
  feedbackId: Schema.NonEmptyString,
  variantId: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  range: Schema.optional(PartRange),
  choices: Schema.optional(Schema.Record(Schema.String, PartSide)),
  split: Schema.optional(Schema.Boolean),
  ...Revisions,
});

const mergeOptions = (body: {
  readonly range?: { readonly from: number; readonly until: number } | undefined;
  readonly choices?: Readonly<Record<string, "mine" | "theirs">> | undefined;
  readonly split?: boolean | undefined;
}): VariantMergeOptions => ({
  ...(body.range !== undefined && { range: body.range }),
  ...(body.choices !== undefined && { choices: body.choices }),
  ...(body.split !== undefined && { split: body.split }),
});

const ResolveBody = Schema.Struct({
  feedbackId: Schema.NonEmptyString,
  resolution: Schema.optional(Schema.String),
  ...Revisions,
});

/** Read beside the FeedbackInput fields of the same body. */
const EditVia = Schema.Struct({
  agent: Schema.optional(AgentChoice),
  delivery: Schema.optional(Delivery),
  ...ModelSettings.fields,
});

const RunBody = Schema.Struct({
  feedbackId: Schema.NonEmptyString,
  agent: Schema.optional(AgentName),
  ...ModelSettings.fields,
});

/** One waiting request, the listed ones still waiting, or every one on the item. */
const CancelBody = Schema.Struct({
  feedbackId: Schema.optional(Schema.NonEmptyString),
  feedbackIds: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  ...Revisions,
});

/** `seenBody`: what the request asked when the user changed it. */
const RewordBody = Schema.Struct({
  feedbackId: Schema.NonEmptyString,
  body: Schema.String,
  seenBody: Schema.optional(Schema.String),
  ...Revisions,
});

const decodeRevisions = Schema.decodeUnknownEffect(RevisionBody);

const decodePruneBody = Schema.decodeUnknownEffect(Schema.fromJsonString(RevisionBody));

const decodeEditVia = Schema.decodeUnknownEffect(EditVia);

const decodeFeedbackInput = Schema.decodeUnknownEffect(FeedbackInput);

const resolutionOf = (text: string | undefined) => text?.trim() || "Resolved in the web UI";

/**
 * Record an edit request with its context files, then start the agent headlessly (streamed on
 * /api/item/run), line it up behind the item's run, or leave it queued for copy-paste.
 */
const editRoute = Effect.gen(function* () {
  const ws = yield* Workspace;
  const runs = yield* RunRegistry;
  const id = yield* queryId;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const body = yield* request.json;
  const { agent, delivery, ...settings } = yield* decodeEditVia(body);
  const input = yield* decodeFeedbackInput(body);
  const { ifMatch } = yield* decodeRevisions(body);
  const via = agent ?? ws.config.agent.default;

  // Requests take turns here, so each sees whether the one before it started or lined up.
  return yield* runs.exclusive(
    id,
    Effect.gen(function* () {
      const { requested, dispatched } = yield* sendEdit(
        id,
        input,
        via,
        settings,
        delivery,
        workOn(id),
        ifMatch,
      );

      if (dispatched.steered !== true && dispatched.duplicate !== true)
        yield* trackUsage("edit_requested", { versions: input.variants ?? 1 });

      return {
        // Once the run starts, `item.doc` shows the request out of the line before the run saves
        // it; `item.revisions.item` is still the token of what this send saved.
        item: yield* itemDetail(requested.item),
        feedbackId: requested.feedback.id,
        sent: dispatched.sent,
        steered: dispatched.steered,
        warnings: [...requested.warnings, ...dispatched.warnings],
      };
    }),
  );
});

/** Send a queued request to an agent. */
const runRoute = Effect.gen(function* () {
  const ws = yield* Workspace;
  const runs = yield* RunRegistry;
  const id = yield* queryId;
  const body = yield* HttpServerRequest.schemaBodyJson(RunBody);
  const { feedbackId, agent = defaultAgent(ws), ...settings } = body;
  const request = yield* findFeedback(yield* getItem(id), feedbackId);

  if (request.status !== "open")
    return yield* new InvalidRequest({ message: "Only an open request can run" });

  if (yield* runIsLive(request.run))
    return yield* new Conflict({ message: "Another run is working on this request" });

  yield* agentBin(agent);
  yield* requireTrust(agent);

  if (yield* runs.isRunning(id))
    return yield* new Conflict({ message: "An agent is already working on this item" });

  yield* workOn(id);
  yield* runs.exclusive(id, runs.start({ itemId: id, feedbackId, agent, ...settings }));

  return { ok: true };
});

/** Start the item's waiting line again, after a run on it failed or was stopped. */
const continueRoute = withId((id) =>
  Effect.gen(function* () {
    yield* workOn(id);

    const runs = yield* RunRegistry;

    return yield* runs.exclusive(
      id,
      Effect.gen(function* () {
        const next = yield* nextQueued(id);

        if (Option.isNone(next)) {
          return yield* new InvalidRequest({ message: "No request is waiting on this item" });
        }

        const agent = next.value.agent;

        yield* agentBin(agent);
        yield* requireTrust(agent);
        yield* runs.start(next.value);

        return { ok: true };
      }),
    );
  }),
);

/** A comment or request added as is, from the item the board read (`ifMatch`). */
const feedbackRoute = Effect.fn("server.feedback")(function* (id: string) {
  const body = yield* (yield* HttpServerRequest.HttpServerRequest).json;
  const input = yield* decodeFeedbackInput(body);
  const { ifMatch } = yield* decodeRevisions(body);

  const added = yield* addFeedback(
    id,
    input,
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    false,
    ifMatch,
  );

  return yield* itemDetail(added.item);
});

const pruneRoute = Effect.fn("server.prune")(function* (id: string) {
  const text = yield* (yield* HttpServerRequest.HttpServerRequest).text;
  const ifMatch = text.trim() === "" ? undefined : (yield* decodePruneBody(text)).ifMatch;

  return yield* itemDetail(yield* pruneVersions(id, ifMatch));
});

const changeItem = <A, RD, E, R>(
  schema: Schema.ConstraintDecoder<A, RD>,
  change: (id: string, body: A) => Effect.Effect<Item, E, R>,
) =>
  withId((id) =>
    Effect.flatMap(HttpServerRequest.schemaBodyJson(schema), (body) =>
      Effect.flatMap(change(id, body), itemDetail),
    ),
  );

export const editRoutes = HttpRouter.addAll([
  json("POST", "/api/item/feedback", withId(feedbackRoute)),
  json(
    "POST",
    "/api/item/feedback/resolve",
    changeItem(ResolveBody, (id, body) =>
      Effect.map(
        resolveEditWithCanvas(
          id,
          body.feedbackId,
          resolutionOf(body.resolution),
          undefined,
          undefined,
          undefined,
          checkItem(id, body.ifMatch),
        ),
        (resolved) => resolved.item,
      ),
    ),
  ),
  json("POST", "/api/item/edit", editRoute),
  json("POST", "/api/item/edit/run", runRoute),
  json("POST", "/api/item/edit/continue", continueRoute),
  json(
    "POST",
    "/api/item/edit/cancel",
    changeItem(CancelBody, (id, body) =>
      cancelWaiting(id, body.feedbackId, body.feedbackIds, body.ifMatch),
    ),
  ),
  json(
    "POST",
    "/api/item/edit/reword",
    changeItem(RewordBody, (id, body) =>
      rewordWaiting(id, body.feedbackId, body.body, body.seenBody, body.ifMatch),
    ),
  ),
  json(
    "POST",
    "/api/item/edit/stop",
    withId((id) =>
      Effect.map(
        Effect.flatMap(RunRegistry, (runs) => runs.stop(id)),
        (stopped) => ({ ok: true, stopped }),
      ),
    ),
  ),
  json(
    "GET",
    "/api/item/edit/prompt",
    Effect.gen(function* () {
      const query = yield* HttpServerRequest.schemaSearchParams(FeedbackQuery);
      const material = yield* EditMaterial;

      yield* material.ready(query.id, query.feedbackId);
      const item = yield* getItem(query.id);
      const feedback = yield* findFeedback(item, query.feedbackId);

      return { prompt: yield* buildEditPrompt(item, feedback) };
    }),
  ),
  json(
    "POST",
    "/api/item/edit/approve",
    changeItem(FeedbackRef, (id, body) => approveEdit(id, body.feedbackId, body.ifMatch)),
  ),
  json(
    "POST",
    "/api/item/edit/pick",
    changeItem(PickBody, (id, body) =>
      pickVariant(
        id,
        body.feedbackId,
        body.variantId,
        body.ifMatch,
        body.file === undefined ? undefined : { file: body.file, revision: body.revision },
      ).pipe(Effect.tap(() => trackUsage("take_kept"))),
    ),
  ),
  json(
    "POST",
    "/api/item/edit/merge/preview",
    withId((id) =>
      Effect.flatMap(HttpServerRequest.schemaBodyJson(MergePreviewBody), (body) =>
        previewVariantMerge(id, body.feedbackId, body.variantId, mergeOptions(body)),
      ),
    ),
  ),
  json(
    "POST",
    "/api/item/edit/merge",
    changeItem(MergeApplyBody, (id, body) =>
      applyVariantMerge(
        id,
        body.feedbackId,
        body.variantId,
        { ...mergeOptions(body), revision: body.revision },
        undefined,
        body.ifMatch,
      ).pipe(Effect.map((result) => result.item)),
    ),
  ),
  json(
    "POST",
    "/api/item/edit/restore",
    changeItem(FeedbackRef, (id, body) => restoreBefore(id, body.feedbackId, body.ifMatch)),
  ),
  // Older boards call this on export, without a body. Only a completed item can drop alternatives.
  json("POST", "/api/item/edit/prune", withId(pruneRoute)),
  runStream("/api/item/run", RunRegistry, getItem),
]);
