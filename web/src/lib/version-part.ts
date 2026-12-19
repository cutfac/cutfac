import { Option } from "effect";

import type { PartItem } from "../../../src/core/variantMergeSchema.ts";
import type { Feedback } from "../api.ts";
import type { Messages } from "../i18n/index.ts";

type PartSide = PartItem["choice"];

export interface SecondsText {
  readonly text: string;
  readonly clock: boolean;
}

/** Seconds as a short span text: `12`, `10.5`, then `1:05` and `1:05.5` from a minute on. */
export function secondsText(seconds: number): SecondsText {
  const tenths = Math.round(Math.max(0, seconds) * 10);

  if (tenths < 600) {
    const whole = Math.floor(tenths / 10);
    const fraction = tenths % 10;

    return {
      text: fraction === 0 ? String(whole) : `${whole}.${fraction}`,
      clock: false,
    };
  }

  const minutes = Math.floor(tenths / 600);
  const rest = tenths % 600;
  const whole = Math.floor(rest / 10);
  const fraction = rest % 10;

  return {
    text: `${minutes}:${String(whole).padStart(2, "0")}${fraction === 0 ? "" : `.${fraction}`}`,
    clock: true,
  };
}

export function spanText(t: Messages, from: number, until: number): string {
  const start = secondsText(from);
  const end = secondsText(until);

  return t.versions.part.span(start.text, end.text, start.clock || end.clock);
}

/** The first cut strictly inside an edge item's current range. */
export function cutInside(item: PartItem, cuts: readonly number[]): Option.Option<number> {
  const mine = item.mine;

  if (item.kind !== "edge" || mine === undefined) return Option.none();

  return Option.fromUndefinedOr(cuts.find((cut) => mine.from < cut && cut < mine.until));
}

/** Choices for the items still in the list. */
export function knownChoices(
  choices: Readonly<Record<string, PartSide>>,
  items: readonly PartItem[],
) {
  const ids = new Set(items.map((item) => item.id));
  const kept: Record<string, PartSide> = {};

  for (const [id, side] of Object.entries(choices)) {
    if (ids.has(id)) kept[id] = side;
  }

  return kept;
}

/** Whether every item in `after` was already in `before`, by id. */
export function allSeen(before: readonly PartItem[], after: readonly PartItem[]): boolean {
  const seen = new Set(before.map((item) => item.id));

  return after.every((item) => seen.has(item.id));
}

/** Whether the session's film is still the exact one this card put there. */
export function stillOwns<T>(owned: T | undefined, current: T | undefined): owned is T {
  return owned !== undefined && current === owned;
}

export interface SessionSnapshot {
  readonly media: string | undefined;
  readonly previewId: string | undefined;
  readonly revision: string | undefined;
}

/** Whether the open media, history preview or saved film changed since the snapshot. */
export const sessionMoved = (snapshot: SessionSnapshot, current: SessionSnapshot) =>
  snapshot.media !== current.media ||
  snapshot.previewId !== current.previewId ||
  snapshot.revision !== current.revision;

export type TakenPart = { readonly start: number; readonly end: number } | "unknown";

/** The seconds of the picked version's part, while a combined result is in use. */
export function takenPart(feedback: Feedback): Option.Option<TakenPart> {
  const variants = feedback.variants;

  if (variants?.combined === undefined) return Option.none();

  return Option.some(
    variants.part === undefined
      ? "unknown"
      : { start: variants.part.start, end: variants.part.end },
  );
}
