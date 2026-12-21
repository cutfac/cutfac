import { Effect } from "effect";

import { checkFormatDoc } from "./formatSpec.ts";
import type { Item } from "./items.ts";
import type { Format } from "./library.ts";
import { Workspace } from "./workspace.ts";

/** The item's inputs as the format names them, with the files to read for each choice. */
export const inputLines = Effect.fnUntraced(function* (item: Item, format: Format | undefined) {
  const ws = yield* Workspace;
  const fields = format?.doc.inputs ?? [];
  const lines: string[] = [];

  for (const [id, value] of Object.entries(item.doc.inputs ?? {})) {
    const field = fields.find((candidate) => candidate.id === id);
    const choice = field?.choices.find((candidate) => candidate.id === value);

    if (field === undefined || format === undefined) {
      lines.push(`- ${id}: ${value}`);
      continue;
    }

    if (choice === undefined) {
      lines.push(`- ${field.title}: ${value}`);
      continue;
    }

    const files = yield* Effect.forEach(choice.files, (file) => ws.abs(`${format.dir}/${file}`));
    const read = files.length === 0 ? "" : `; read ${files.join(", ")}`;

    lines.push(`- ${field.title}: ${choice.title} (${choice.id})${read}`);
  }

  return lines;
});

export interface FormatNotes {
  readonly lines: ReadonlyArray<string>;
  readonly missing: ReadonlyArray<string>;
}

/** The format's own files and skills, and what it still lacks on this machine. */
export const formatLines = Effect.fnUntraced(function* (format: Format) {
  const ws = yield* Workspace;
  const check = yield* checkFormatDoc(format);
  const files = [`${format.dir}/format.yaml`];

  if (format.readme !== undefined) files.push(`${format.dir}/README.md`);

  const read = yield* Effect.forEach(files, (file) => ws.abs(file));
  const lines = [`- Format: ${format.id}. Read ${read.join(" and ")} first.`];

  const skills = yield* Effect.forEach(Object.entries(check.skills), ([name, file]) =>
    Effect.map(ws.abs(file), (path) => `${name} (${path})`),
  );

  if (skills.length > 0) lines.push(`- Skills to follow: ${skills.join(", ")}`);

  const missing = check.problems.map((problem) => problem.message);

  return { lines, missing };
});

export const itemBriefLines = Effect.fnUntraced(function* (
  item: Item,
  format: Format | undefined,
  notes: FormatNotes | undefined,
) {
  const named = item.doc.format === undefined ? [] : [`- Format: ${item.doc.format}`];

  const brief = [
    ...(notes?.lines ?? named),
    ...(yield* inputLines(item, format)),
    ...(item.doc.hook === undefined ? [] : [`- Hook: ${item.doc.hook}`]),
    ...(item.doc.notes === undefined ? [] : [`- Notes: ${item.doc.notes}`]),
  ];

  return brief.length === 0 ? [] : ["Item brief:", ...brief, ""];
});
