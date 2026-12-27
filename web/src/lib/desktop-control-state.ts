import { Equal, Option, Schema } from "effect";

import { videoId } from "../../../src/core/sceneSchema.ts";
import { shotsOf } from "../../../src/core/shotRef.ts";
import {
  ControlItemId,
  ControlPointer,
  ControlPointerRegion,
  ControlSelection,
  ControlTimeRange,
  type ControlState,
} from "../../../src/desktopControlProtocol.ts";
import type { EditorSession } from "./editor-session.ts";
import { requestPointers } from "./pointer-draft.ts";
import { cutRef, type Target } from "./target.ts";

const validId = Schema.is(ControlSelection.fields.cuts.schema.value);

const validTime = Schema.is(ControlTimeRange.fields.from);

const validMedia = Schema.is(ControlItemId);

const validRegion = Schema.is(ControlPointerRegion);

const validPointer = Schema.is(ControlPointer);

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

function pointersOf(session: EditorSession, target: Target): ControlSelection["pointers"] {
  const kept = new Map<string, ControlPointer>();

  function add(
    media: string | undefined,
    time: number,
    end: number | undefined,
    region: Target["region"],
  ) {
    const box = region && { x: region.x, y: region.y, w: region.w, h: region.h };

    const pointer = {
      time,
      ...(validTime(end) && end >= time && { end }),
      ...(validRegion(box) && { region: box }),
      ...(validMedia(media) && { media }),
    };

    if (validPointer(pointer)) kept.set(JSON.stringify(pointer), pointer);
  }

  if (!target.lost) {
    const { start, end, region } = target;
    const media = session.get("media");

    if (validTime(start)) add(media, start, end, region);
    else if (region && validTime(region.at) && validRegion(region))
      add(media, region.at, end, region);
  }

  for (const { item, part } of requestPointers(session.get("pointers"))) {
    if (kept.size === 16) break;

    if (!validMedia(item.id)) continue;
    const at = part?.region?.at;
    const time = validTime(part?.timecode) ? part.timecode : validTime(at) ? at : 0;
    add(item.id, time, part?.end, part?.region);
  }

  const [first, ...rest] = kept.values();

  return first ? [first, ...rest] : undefined;
}

function selectionOf(session: EditorSession): ControlSelection | null {
  const target = session.get("target");
  const story = session.get("storySelection");
  const range = target.lost ? undefined : timeRange(target);
  const ref = target.lost ? undefined : Option.getOrUndefined(cutRef(target));
  const timeline = ref ? shotsOf(ref).map(({ shot }) => shot) : [];
  const cuts = selectionIds([...timeline, ...(story?.cuts ?? [])]);
  const items = selectionIds(story?.items ?? []);
  const pointers = pointersOf(session, target);

  if (!range && !cuts && !items && !pointers) return null;

  return {
    ...(range && { range }),
    ...(cuts && { cuts }),
    ...(items && { items }),
    ...(pointers && { pointers }),
  };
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

  if (
    focusedItem === null ||
    !session ||
    (session.item && videoId(session.item.id) !== focusedItem)
  )
    return { ...base, playhead: null, selection: null };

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
