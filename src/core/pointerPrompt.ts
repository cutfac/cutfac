import { Effect, Option, Schema } from "effect";

import { clipSpan } from "./clipSlice.ts";
import { type FrameRate, frameAt, secondsAt } from "./composition.ts";
import { ClipSpan, type SelectionAnchor } from "./compositionTime.ts";
import { formatTimecode } from "./editTarget.ts";
import {
  type PointerEvidence,
  quotePointerData,
  type resolveItemPointers,
} from "./pointerEvidence.ts";
import { observationFor, type PartEvidence } from "./pointerPartEvidence.ts";
import { MAX_EXCERPT_BYTES, PointerExcerpt } from "./pointerParts.ts";
import type { FollowUp } from "./schema.ts";
import { Workspace } from "./workspace.ts";

const displayId = (id: string) => quotePointerData(id).slice(1, -1);

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

const decodeExcerpt = Schema.decodeEffect(Schema.fromJsonString(PointerExcerpt));

const excerptInfo = Effect.fnUntraced(function* (file: string) {
  const ws = yield* Workspace;
  const text = yield* ws.peekText(file, MAX_EXCERPT_BYTES);

  return yield* decodeExcerpt(text);
});

const times = (start: number, end?: number) =>
  end === undefined ? formatTimecode(start) : `${formatTimecode(start)}–${formatTimecode(end)}`;

function frameLabel({ frames }: PartEvidence, fps: FrameRate | undefined) {
  if (frames === undefined) return "";

  const span =
    frames.until === frames.from + 1
      ? `frame ${frames.from}`
      : `frames ${frames.from}–${frames.until}`;

  if (fps === undefined) return ` (${span})`;
  const rate = fps.den === 1 ? fps.num : `${fps.num}/${fps.den}`;

  return ` (${span} at ${rate} fps)`;
}

const sameSpan = Schema.toEquivalence(ClipSpan);

function boxFrame(saved: PointerExcerpt, at: number, mark: SelectionAnchor["mark"]) {
  const frame = frameAt(saved.fps, at);
  const last = saved.scenes.at(-1);

  // An excerpt can end before the film. Clamp only if the box was on its last frame.
  if (saved.truncated || last === undefined || frame < last.until || mark === undefined)
    return frame;

  return sameSpan(mark, clipSpan(last.scene, last.scene.frames - 1)) ? last.until - 1 : frame;
}

const describePart = Effect.fnUntraced(function* (
  part: PartEvidence,
  anchor: SelectionAnchor | undefined,
) {
  const { timecode, end, region, excerpt, frame, now } = part;

  const saved =
    excerpt === undefined
      ? undefined
      : Option.getOrUndefined(yield* Effect.option(excerptInfo(excerpt)));

  const start = timecode ?? region?.at;
  const label = start === undefined ? "" : times(start, end);

  const lines = [
    `  Part: ${label}${frameLabel(part, anchor?.fps ?? saved?.fps)} as the user saw it when sending.`,
  ];

  if (saved !== undefined && saved.scenes.length > 0) {
    const scenes = saved.scenes.map(
      ({ scene, from }) =>
        `${quotePointerData(scene.id)} (from ${formatTimecode(secondsAt(saved.fps, from))})`,
    );

    lines.push(`  Scenes: ${scenes.join(", ")}.`);
  } else if (anchor !== undefined) {
    const clips = new Set(anchor.spans.map((span) => span.id));
    lines.push(`  Clips: ${Array.from(clips, quotePointerData).join(", ")}.`);
  }

  if (region !== undefined) {
    const { at, x, y, w, h } = region;
    const layer = anchor?.layer;

    const focus =
      layer === undefined ? "" : ` on layer ${quotePointerData(layer.id)} (${layer.kind})`;

    const mark = saved === undefined ? undefined : boxFrame(saved, at, anchor?.mark);

    const shot = saved?.scenes.find(
      ({ from, until }) => mark !== undefined && from <= mark && mark < until,
    );

    const where = shot === undefined ? "" : ` in ${quotePointerData(shot.scene.id)}`;
    lines.push(
      `  Box at ${formatTimecode(at)}${focus}${where}: x ${x}, y ${y}, width ${w}, height ${h} (fractions of the frame).`,
    );
  }

  const files = [];

  if (excerpt !== undefined) {
    const note = saved?.truncated === true ? "partial scene list" : "those scenes";
    files.push(
      `excerpt ${quotePointerData(excerpt)} (${note} as composition JSON, assets relative to the source folder)`,
    );
  }

  if (frame !== undefined) files.push(`frame ${quotePointerData(frame)} (what the user saw)`);

  if (files.length > 0) lines.push(`  Saved with this request: ${files.join(", ")}.`);

  if (now.state === "at")
    lines.push(
      `  The video may have changed since. The same part is now at ${times(now.start, end === undefined ? undefined : now.end)}.`,
    );

  if (now.state === "gone") lines.push("  That part is no longer in the video.");

  return lines;
});

function describe(source: PointerEvidence, part: string[]) {
  const label = `- ${quotePointerData(source.title)} (item ${displayId(source.id)})`;

  if (source.state !== "available") {
    const reason = source.state === "replaced" ? "was replaced" : `is ${source.state}`;

    if (source.part === undefined)
      return [`${label}: the source ${reason}. Do not substitute a similarly titled item.`];

    const files =
      source.part.excerpt === undefined && source.part.frame === undefined
        ? "No saved files remain for this part."
        : "Use only the files saved with this request. Do not follow asset paths into the missing or changed source folder.";

    return [
      `${label}: the source ${reason}.`,
      ...part,
      `  ${files} Do not substitute a similarly titled item.`,
    ];
  }

  const { composition, plan, media } = source;
  const lines = [`${label}: ${source.status}, folder ${quotePointerData(source.absDir)}`, ...part];

  if (source.part?.now.state === "unknown")
    lines.push("  The current position of this part is unknown.");

  if (source.busy === "variants")
    lines.push(
      "  A variants request is in progress on this video. The composition and output being edited are temporary until the user picks a take. Read it again later.",
    );

  for (const note of source.notes ?? []) lines.push(`  ${note}`);

  if (composition !== undefined) {
    const { path, scenes, seconds, width, height, output } = composition;
    lines.push(
      `  Editable composition: ${quotePointerData(path)} (${count(scenes, "scene")}, ${Number(seconds.toFixed(3))} s, ${width}×${height}; declared output ${quotePointerData(output)}).`,
    );
  }

  if (plan !== undefined) {
    const shots = plan.shots === undefined ? "" : `, ${count(plan.shots, "shot")}`;
    const file = plan.path === undefined ? "" : ` in ${quotePointerData(plan.path)}`;
    lines.push(
      `  Saved plan: ${plan.kind} ${quotePointerData(plan.title)}${shots} (version ${quotePointerData(plan.version)})${file}.`,
    );
  }

  if (media !== undefined) {
    const note = media.note === undefined ? "" : ` (${media.note})`;
    lines.push(`  Output ${media.kind}: ${quotePointerData(media.path)}${note}.`);
  }

  lines.push(`  Read with ${source.read.join(" and ")}.`);

  return lines;
}

export const pointerLines = Effect.fn("edits.pointerLines")(function* (
  ownerId: string,
  message: FollowUp,
  resolve: typeof resolveItemPointers,
) {
  const { pointers, pointerObservations } = message;

  if (pointers === undefined || pointers.length === 0) return [];

  const sources = yield* resolve(ownerId, pointers, pointerObservations);

  const descriptions = yield* Effect.forEach(sources, (source, index) =>
    Effect.gen(function* () {
      if (source.part === undefined) return describe(source, []);

      const seen = Option.getOrUndefined(
        observationFor(pointers[index], pointerObservations?.[index]),
      );

      return describe(source, yield* describePart(source.part, seen?.anchor));
    }),
  );

  return [
    sources.some((source) => source.part !== undefined)
      ? "Videos attached to this request (read-only):"
      : "Videos attached to this request (live, read-only; not snapshots):",
    ...descriptions.flat(),
    `Use only what this request needs. Do not edit, render or export the referenced video. Work only on item ${displayId(ownerId)}.`,
    "",
  ];
});
