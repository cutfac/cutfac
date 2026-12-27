import { Equal, Option, Schema } from "effect";

import { shotsOf } from "../../../src/core/shotRef.ts";
import {
  ControlSelection,
  ControlTimeRange,
  type ControlState,
} from "../../../src/desktopControlProtocol.ts";
import type { EditorSession } from "./editor-session.ts";
import { cutRef, type Target } from "./target.ts";

const validId = Schema.is(ControlSelection.fields.cuts.schema.value);

const validTime = Schema.is(ControlTimeRange.fields.from);

export function selectionIds(
  ids: readonly (string | undefined)[],
): readonly [string, ...string[]] | undefined {
  if (ids.length === 0) return;
  const kept = new Set<string>();

  for (const id of ids) {
    if (validId(id)) kept.add(id);

    if (kept.size === 256) break;
  }

  const [first, ...rest] = kept;

  return first === undefined ? undefined : [first, ...rest];
}

function timeRange({ start, end, region }: Target) {
  if (validTime(start)) {
    return { from: start, until: validTime(end) && end >= start ? end : start };
  }

  if (validTime(region?.at)) return { from: region.at, until: region.at };
}

function selectionOf(session: EditorSession): ControlSelection | null {
  const target = session.get("target");
  const story = session.get("storySelection");
  const range = target.lost ? undefined : timeRange(target);
  const ref = target.lost ? undefined : Option.getOrUndefined(cutRef(target));
  const timeline = ref ? shotsOf(ref).map(({ shot }) => shot) : [];
  const cuts = selectionIds([...timeline, ...(story?.cuts ?? [])]);
  const items = selectionIds(story?.items ?? []);

  if (!range && !cuts && !items) return null;

  return { ...(range && { range }), ...(cuts && { cuts }), ...(items && { items }) };
}

interface ControlView {
  readonly root: string;
  readonly name: string;
  readonly tabs: readonly string[];
  readonly focusedItem: string | null;
  readonly session: EditorSession | undefined;
}

export function projectControlState({
  root,
  name,
  tabs,
  focusedItem,
  session,
}: ControlView): ControlState {
  const base = { workspace: { root, name }, tabs, focusedItem };

  if (focusedItem === null || !session) return { ...base, playhead: null, selection: null };

  const { position } = session.player;
  const { settledSrc, duration } = session.player.getState();

  const ready =
    settledSrc !== undefined || duration > 0 || position > 0 || session.composition != null;

  const playhead = ready && validTime(position) ? position : null;

  return { ...base, playhead, selection: selectionOf(session) };
}

export function sameControlState(a: ControlState | undefined, b: ControlState): boolean {
  return Equal.equals(a, b);
}
