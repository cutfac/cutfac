import { Effect } from "effect";

import {
  type PointerEvidence,
  quotePointerData,
  type resolveItemPointers,
} from "./pointerEvidence.ts";
import type { FollowUp } from "./schema.ts";

const displayId = (id: string) => quotePointerData(id).slice(1, -1);

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

function describe(source: PointerEvidence) {
  const label = `- ${quotePointerData(source.title)} (item ${displayId(source.id)})`;

  if (source.state !== "available") {
    const reason = source.state === "replaced" ? "was replaced" : `is ${source.state}`;

    return [`${label}: the source ${reason}. Do not substitute a similarly titled item.`];
  }

  const { composition, plan, media } = source;
  const lines = [`${label}: ${source.status}, folder ${quotePointerData(source.absDir)}`];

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
  if (message.pointers === undefined || message.pointers.length === 0) return [];

  const sources = yield* resolve(ownerId, message.pointers, message.pointerObservations);

  return [
    "Videos attached to this request (live, read-only; not snapshots):",
    ...sources.flatMap(describe),
    `Use only what this request needs. Do not edit, render or export the referenced video. Work only on item ${displayId(ownerId)}.`,
    "",
  ];
});
