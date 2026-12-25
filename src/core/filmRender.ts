import { type Crypto, Effect, Schema } from "effect";

import { FrameIndex, FrameRange } from "./composition.ts";
import { exportPlan, recordExport, type ExportPlan } from "./compositionExport.ts";
import { type CutfacError, InvalidRequest } from "./errors.ts";
import { getItem, isItemId } from "./itemRead.ts";
import type { Workspace } from "./workspace.ts";

export const FilmIntent = Schema.Struct({
  id: Schema.String.check(Schema.makeFilter(isItemId)),
  revision: Schema.NonEmptyString,
  range: Schema.optional(FrameRange),
  focus: Schema.optional(FrameIndex),
  label: Schema.optional(Schema.String),
  publish: Schema.optional(Schema.Boolean),
});

export type FilmIntent = typeof FilmIntent.Type;

export const planFilm = Effect.fn("filmRender.plan")(function* (
  intent: FilmIntent,
): Effect.fn.Return<{ gpu: boolean; plan: ExportPlan }, CutfacError, Workspace | Crypto.Crypto> {
  const { id, revision, range, focus, publish } = intent;

  if (range !== undefined && publish !== undefined)
    return yield* new InvalidRequest({ message: "Omit publish when rendering a review range." });

  const source = yield* getItem(id);
  const { gpu, ...plan } = yield* exportPlan(source, revision, range, focus);

  if (gpu && range === undefined && publish !== true)
    return yield* new InvalidRequest({
      message: "Set publish: true to export the full GPU film, or pass a range for review.",
    });

  if (publish === false)
    return yield* new InvalidRequest({
      message:
        "Full renders publish the MP4. Omit publish or set it to true, or pass a review range instead.",
    });

  return { gpu, plan: { ...plan, record: recordExport(source, plan.output) } };
});
