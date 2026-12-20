import { Option, Schema } from "effect";

import { CanvasChangeRecord, MAX_CANVAS_CHANGES } from "./canvasChange.ts";
import { Outline, type CreativeRequest } from "./creative.ts";
import { CanvasOp, MAX_CANVAS_ITEMS, PlanningCanvas, RowPlace } from "./planningCanvas.ts";
import { identifyShots, PlanValue, replyPlans } from "./planningResult.ts";
import type { Feedback } from "./schema.ts";
import { Concept, Shot } from "./storyboard.ts";

const position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const draftShot = Schema.Struct({ ...Shot.fields, seconds: Schema.Finite, visual: Schema.String });

export const DraftPlan = Schema.Struct({
  ...Concept.fields,
  title: Schema.String,
  shots: Schema.Array(draftShot).check(Schema.isMinLength(1)),
});

export const DraftOutline = Schema.Struct({
  ...Outline.fields,
  title: Schema.String,
  hook: Schema.String,
  story: Schema.String,
  cast: Schema.String,
  look: Schema.String,
  script: Schema.String,
});

export const DraftValue = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("board"), plan: DraftPlan }),
  Schema.Struct({ kind: Schema.Literal("outline"), outline: DraftOutline }),
  Schema.Struct({ kind: Schema.Literal("ideas"), selected: Schema.Array(position) }),
]);

export type DraftValue = typeof DraftValue.Type;

const id = Schema.NonEmptyString;

export const PlanOrigin = Schema.Literals(["duplicate", "copy", "edit", "film"]);

export type PlanOrigin = typeof PlanOrigin.Type;

export const PlanVersion = Schema.Struct({
  id,
  feedbackId: id,
  index: position,
  at: Schema.String,
  parent: Schema.optionalKey(id),
  manual: Schema.optionalKey(Schema.Literal(true)),
  origin: Schema.optionalKey(PlanOrigin),
  value: PlanValue,
});

export type PlanVersion = typeof PlanVersion.Type;

export const PlanDraft = Schema.Struct({ base: id, token: id, value: DraftValue });

export type PlanDraft = typeof PlanDraft.Type;

export const Planning = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.optionalKey(position),
  created: Schema.String,
  current: Schema.optionalKey(id),
  versions: Schema.Array(PlanVersion),
  drafts: Schema.Array(PlanDraft),
  canvas: Schema.optionalKey(PlanningCanvas),
  canvasChanges: Schema.optionalKey(
    Schema.Array(CanvasChangeRecord).check(Schema.isMaxLength(MAX_CANVAS_CHANGES)),
  ),
});

export type Planning = typeof Planning.Type;

const target = { base: id, expected: Schema.NullOr(id) };

export const PlanningChange = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("draft"), ...target, value: DraftValue }),
  Schema.Struct({
    kind: Schema.Literal("fork"),
    base: id,
    value: PlanValue,
    row: Schema.optionalKey(RowPlace),
  }),
  Schema.Struct({ kind: Schema.Literal("discard"), ...target }),
  Schema.Struct({ kind: Schema.Literal("checkpoint"), ...target }),
  Schema.Struct({ kind: Schema.Literal("select"), base: id, expected: Schema.NullOr(id) }),
  Schema.Struct({
    kind: Schema.Literal("canvas"),
    ops: Schema.NonEmptyArray(CanvasOp).check(Schema.isMaxLength(MAX_CANVAS_ITEMS * 2)),
  }),
  Schema.Struct({ kind: Schema.Literal("canvas-undo"), feedback: id }),
]);

export type PlanningChange = typeof PlanningChange.Type;

export function planTitle(value: PlanValue) {
  switch (value.kind) {
    case "ideas":
      return value.ideas.map((i) => i.title).join(" · ");
    case "outline":
      return value.outline.title;
    case "board":
      return value.plan.title;
  }
}

export function planContext(entries: readonly Feedback[], entry: Feedback) {
  let source = entry;
  const seen = new Set<string>();

  while (source.storyboard?.parent !== undefined && !seen.has(source.id)) {
    seen.add(source.id);
    const previous = entries.find((f) => f.id === source.storyboard?.parent);

    if (previous === undefined) break;
    source = previous;
  }

  const { seed, ideas, outline } = source.creative ?? {};

  return {
    parent: entry.id,
    seed: seed ?? source.body,
    ...(ideas && { ideas }),
    ...(outline && { outline }),
  };
}

export function latestVersion(book: Planning | undefined, feedbackId: string, index = 0) {
  return Option.fromUndefinedOr(
    book?.versions.findLast(
      (v) => v.feedbackId === feedbackId && v.index === index && v.manual !== true,
    ),
  );
}

export function asVersion(
  entry: Feedback,
  index: number,
  value: PlanValue,
  key: string,
  parent?: string,
): PlanVersion {
  const plan =
    value.kind === "board"
      ? identifyShots(value.plan, key, entry.storyboard?.plan ?? entry.creative?.plan)
      : undefined;

  return {
    id: key,
    feedbackId: entry.id,
    index,
    at: entry.run?.finishedAt ?? entry.resolvedAt ?? entry.at,
    ...(parent && { parent }),
    value: plan !== undefined ? { kind: "board", plan } : value,
  };
}

export function priorPlanning(created: string, entries: readonly Feedback[]): Planning {
  const versions: PlanVersion[] = [];

  for (const f of entries) {
    const text =
      f.run?.status === "done" ? f.run.reply : f.status === "resolved" ? f.resolution : undefined;

    if (text === undefined || text === "") continue;
    const parent = f.storyboard?.parent ?? f.creative?.parent;
    const previous = versions.findLast((v) => v.feedbackId === parent);
    const base = f.storyboard?.base ?? f.creative?.base ?? previous?.id;
    const works = replyPlans(f, text);
    versions.push(
      ...works.map((value, index) => asVersion(f, index, value, `${f.id}/${index}/result`, base)),
    );
  }

  const latest = versions.at(-1);
  const current = latest && versions.find((v) => v.feedbackId === latest.feedbackId);

  return { version: 1, created, versions, drafts: [], ...(current && { current: current.id }) };
}

export function creativeFor(
  version: PlanVersion,
  entries: readonly Feedback[],
  selected: readonly number[] = [],
): Option.Option<CreativeRequest> {
  const feedback = entries.find((f) => f.id === version.feedbackId);

  if (feedback === undefined) return Option.none();
  const value = version.value;
  const context = { ...planContext(entries, feedback), base: version.id };

  switch (value.kind) {
    case "ideas": {
      const ideas = value.ideas.filter((_, i) => selected.includes(i));
      const { parent, seed, base } = context;

      return Option.some(
        ideas.length > 0
          ? { parent, seed, base, kind: "outline", ideas }
          : { parent, seed, base, kind: "ideas", options: value.ideas },
      );
    }

    case "outline":
      return Option.some({ ...context, kind: "outline", outline: value.outline });
    case "board":
      return Option.some({ ...context, kind: "board", plan: value.plan });
  }
}
