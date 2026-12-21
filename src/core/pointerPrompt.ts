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
import { isWholeVersion, MAX_EXCERPT_BYTES, PointerExcerpt } from "./pointerParts.ts";
import type { FollowUp } from "./schema.ts";
import { type ShotRef, shotsOf } from "./shotRef.ts";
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

  if (fps === undefined) return span;
  const rate = fps.den === 1 ? fps.num : `${fps.num}/${fps.den}`;

  return `${span} at ${rate} fps`;
}

const list = new Intl.ListFormat("en-GB");

function cutLabel(ref: ShotRef, range: string, frames: string) {
  const cuts = shotsOf(ref);
  const piece = ref.piece === undefined ? "" : `piece ${ref.piece.index} of ${ref.piece.count} of `;
  const numbers = list.format(cuts.map((cut) => String(cut.number)));
  const ids = list.format(cuts.map((cut) => displayId(cut.shot)));
  const span = frames === "" ? range : `${range}, ${frames}`;
  const plural = cuts.length > 1 ? "s" : "";

  return `${piece}cut${plural} ${numbers} (${span}) of the storyboard behind production request ${displayId(ref.production)} (shot${plural} ${ids})`;
}

function versionLabel(saved: PointerExcerpt | undefined) {
  const label = "the whole video as of the version the user picked";

  if (saved === undefined) return label;
  const duration = formatTimecode(secondsAt(saved.fps, saved.frames.until));
  const scenes = saved.truncated ? "" : `${count(saved.scenes.length, "scene")}, `;

  return `${label} (${scenes}${duration})`;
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
  availableId: string | undefined,
) {
  const { timecode, end, region, shot, excerpt, frame, now } = part;

  const saved =
    excerpt === undefined
      ? undefined
      : Option.getOrUndefined(yield* Effect.option(excerptInfo(excerpt)));

  const start = timecode ?? region?.at;
  const label = start === undefined ? "" : times(start, end);
  const frames = frameLabel(part, anchor?.fps ?? saved?.fps);
  const whole = isWholeVersion(part);
  const lines: string[] = [];

  if (shot !== undefined) {
    lines.push(`  Part: ${cutLabel(shot, label, frames)}, as the user saw it when sending.`);

    if (availableId !== undefined)
      lines.push(
        `  Read ${shot.rest === undefined ? "that" : "each"} cut's intent, line and style frame with get_item({id: ${quotePointerData(availableId)}}).`,
      );
  } else if (whole) {
    lines.push(`  Part: ${versionLabel(saved)}, as the user saw it when sending.`);
  } else {
    const span = frames === "" ? "" : ` (${frames})`;
    lines.push(`  Part: ${label}${span} as the user saw it when sending.`);
  }

  if (!whole && saved !== undefined && saved.scenes.length > 0) {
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

    const scene = saved?.scenes.find(
      ({ from, until }) => mark !== undefined && from <= mark && mark < until,
    );

    const where = scene === undefined ? "" : ` in ${quotePointerData(scene.scene.id)}`;
    lines.push(
      `  Box at ${formatTimecode(at)}${focus}${where}: x ${x}, y ${y}, width ${w}, height ${h} (fractions of the frame).`,
    );
  }

  const files = [];

  if (excerpt !== undefined) {
    const note =
      saved?.truncated === true
        ? "partial scene list as composition JSON"
        : whole
          ? "the whole composition as JSON"
          : "those scenes as composition JSON";

    files.push(
      `excerpt ${quotePointerData(excerpt)} (${note}, assets relative to the source folder)`,
    );
  }

  if (frame !== undefined) files.push(`frame ${quotePointerData(frame)} (what the user saw)`);

  if (files.length > 0) lines.push(`  Saved with this request: ${files.join(", ")}.`);

  if (whole) {
    if (now.state === "at") lines.push("  It is the video as it is now.");
  } else if (shot !== undefined) {
    const subject = shot.rest === undefined ? "That cut is" : "Those cuts are";

    if (now.state === "at") lines.push(`  ${subject} now at ${times(now.start, now.end)}.`);

    if (now.state === "gone") lines.push(`  ${subject} no longer in the video.`);
  } else if (now.state === "at") {
    lines.push(
      `  The video may have changed since. The same part is now at ${times(now.start, end === undefined ? undefined : now.end)}.`,
    );
  } else if (now.state === "gone") lines.push("  That part is no longer in the video.");

  return lines;
});

export const sourceLabel = (source: Pick<PointerEvidence, "id" | "title">) =>
  `- ${quotePointerData(source.title)} (item ${displayId(source.id)})`;

function describe(source: PointerEvidence, part: string[]) {
  const label = sourceLabel(source);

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

  if (source.part?.now.state === "unknown") {
    if (!isWholeVersion(source.part)) lines.push("  The current position of this part is unknown.");
    else if (composition === undefined)
      lines.push("  The video may have changed since that version.");
    else
      lines.push(
        `  The video may have changed since that version; read compose({id: ${quotePointerData(source.id)}}) for how it is now.`,
      );
  }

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

export const describeWholeVideo = (source: PointerEvidence) => describe(source, []);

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

      const availableId = source.state === "available" ? source.id : undefined;

      return describe(source, yield* describePart(source.part, seen?.anchor, availableId));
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
