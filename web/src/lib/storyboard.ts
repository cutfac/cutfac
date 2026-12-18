import { Option, Schema } from "effect";

import { Concept, Shot, type StoryboardEdit } from "../../../src/core/storyboard.ts";
import type { Messages } from "../i18n/index.ts";

export type { Concept, Shot, StoryboardEdit };

export type StoryTarget = Omit<StoryboardEdit, "plan" | "parent">;

export interface StoryPick {
  id: string;
  index: number;
  selected?: readonly number[];
}

export const validPlan = Schema.is(Concept);

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ concepts: Schema.NonEmptyArray(Concept) })),
);

const changes = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ changes: Schema.Array(Schema.Struct({ number: Schema.Int, ...Shot.fields })) }),
  ),
);

export function storyboard(text: string, edit?: StoryboardEdit): Option.Option<readonly Concept[]> {
  const block = /```(?:storyboard|json)\s*\n([\s\S]*?)\n```\s*$/.exec(text.trim());
  const body = block?.[1] ?? text;

  if (!edit) return Option.map(decode(body), (value) => value.concepts);

  return Option.flatMap(changes(body), (value) => {
    const revised = new Map(value.changes.map(({ number, ...shot }) => [number, shot]));

    if (
      value.changes.length !== edit.selected.length ||
      !edit.selected.every((n) => revised.has(n))
    )
      return Option.none();

    const shots = edit.plan.shots.map((shot, i) => revised.get(i + 1) ?? shot);

    return Option.some([{ ...edit.plan, shots }]);
  });
}

export function timeline(shots: readonly Shot[]) {
  let end = 0;

  return shots.map((shot) => {
    const start = end;
    end = Math.round((start + shot.seconds) * 1000) / 1000;

    return { start, end, shot };
  });
}

export function productionRequest(plan: Concept, t: Messages["story"]) {
  return [
    t.make,
    plan.title,
    plan.why,
    ...timeline(plan.shots).map(
      ({ start, end, shot }) =>
        `[${start}–${end}s] ${shot.visual}\n${t.line} · ${shot.line.trim() || t.silent}\n${t.purpose} · ${shot.purpose}`,
    ),
  ].join("\n\n");
}
