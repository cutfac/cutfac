import { Effect } from "effect";

import type { Item } from "./items.ts";
import type { Feedback, FollowUp } from "./schema.ts";
import { isoMillis } from "./time.ts";
import { Workspace } from "./workspace.ts";

const percent = (v: number) => `${Math.round(v * 100)}%`;

export const itemAbs = (item: Item, rel: string) =>
  Effect.flatMap(Workspace, (ws) => ws.abs(`${item.dir}/${rel}`));

export const versionsWanted = (f: Feedback) => f.variants?.wanted ?? 1;

/** `75.25` → `1:15.3`. */
export function formatTimecode(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  const rest = ((tenths % 600) / 10).toFixed(1).padStart(4, "0");

  return `${minutes}:${rest}`;
}

/** Human description of what a request points at, shared by the prompt and the UI copy. */
export function describeTarget(f: FollowUp): string {
  const parts: string[] = [];

  if (f.timecode !== undefined) {
    parts.push(
      f.end === undefined
        ? `at ${formatTimecode(f.timecode)} (${f.timecode}s)`
        : `${formatTimecode(f.timecode)}–${formatTimecode(f.end)} (${f.timecode}s to ${f.end}s)`,
    );
  }

  if (f.region !== undefined) {
    const { x, y, w, h, at } = f.region;
    parts.push(
      `region x ${percent(x)}, y ${percent(y)}, ${percent(w)} wide, ${percent(h)} tall of the frame at ${at}s`,
    );
  }

  return parts.length === 0 ? "the whole file" : parts.join("; ");
}

export const mediaLines = Effect.fnUntraced(function* (item: Item, f: FollowUp, media: string) {
  const source =
    f.context?.revision === undefined
      ? yield* itemAbs(item, media)
      : `live edit ${f.context.revision} for ${media}`;

  const lines = [`- Media: ${source}`, `- Where: ${describeTarget(f)}`];
  const { clip, frame } = f.context ?? {};

  if (clip !== undefined) lines.push(`- Clip of the range: ${yield* itemAbs(item, clip)}`);

  if (frame !== undefined) {
    const marked = f.region === undefined ? "" : " (the red box marks the area)";
    lines.push(`- Frame${marked}: ${yield* itemAbs(item, frame)} — open it`);
  }

  return lines;
});

export const mediaTargetLines = Effect.fnUntraced(function* (
  item: Item,
  f: Feedback,
  media: string,
) {
  const ws = yield* Workspace;
  const lines = yield* mediaLines(item, f, media);
  const { clip, frame, before } = f.context ?? {};

  if (f.context?.revision !== undefined) return lines;

  if (before !== undefined) {
    lines.push(`- Saved copy of the media as it is now: ${yield* itemAbs(item, before)}`);
  }

  if (f.baseline !== undefined && (clip !== undefined || frame !== undefined)) {
    const { mtime } = yield* ws.stat(`${item.dir}/${media}`);

    if (mtime > isoMillis(f.at)) {
      lines.push(
        "- Earlier requests on this item changed the media after the user marked this spot. The clip and frame show it as the user saw it; find the same spot in the media as it is now.",
      );
    }
  }

  lines.push(
    "",
    versionsWanted(f) > 1
      ? "Change only what the request asks for. The media as it was is already saved."
      : "For a requested edit, change only what the user asked for and keep the media file name. The previous version is saved for comparison.",
  );

  return lines;
});
