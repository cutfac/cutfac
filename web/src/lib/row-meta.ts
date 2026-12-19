import { Option } from "effect";

import { planTitle, type PlanVersion, type Planning } from "../../../src/core/planning.ts";
import type { Concept, Shot } from "../../../src/core/storyboard.ts";

type Book = Pick<Planning, "versions" | "drafts">;

export interface RowTarget {
  readonly version: string;
  readonly plan: Concept;
}

export interface MissingEdits {
  readonly from: PlanVersion;
  readonly shots: readonly string[];
  readonly count: number;
}

type TextField = "line" | "visual" | "purpose";

const fields: readonly TextField[] = ["line", "visual", "purpose"];

interface EditedField {
  readonly shot: string;
  readonly field: TextField;
}

interface FoundEdits extends MissingEdits {
  readonly pairs: readonly EditedField[];
  readonly workingPlan: Concept;
}

const boardPlan = (version: PlanVersion | undefined): Concept | undefined =>
  version?.value.kind === "board" ? version.value.plan : undefined;

const draftPlan = (book: Book, working: string): Concept | undefined => {
  const draft = book.drafts.find((entry) => entry.base === working);

  return draft?.value.kind === "board" ? draft.value.plan : undefined;
};

export function workingRow(book: Pick<Planning, "current" | "versions">): string | undefined {
  const seen = new Set<string>();
  let id = book.current;

  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    const version = book.versions.find((entry) => entry.id === id);

    if (version === undefined) return undefined;

    if (version.value.kind === "board") return version.id;

    id = version.parent;
  }

  return undefined;
}

function chainOf(book: Book, leaf: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  let id: string | undefined = leaf;

  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    ids.push(id);
    id = book.versions.find((version) => version.id === id)?.parent;
  }

  return ids;
}

function shotPairs(plan: Concept, before: Concept): EditedField[] {
  const pairs: EditedField[] = [];

  for (const shot of plan.shots) {
    if (shot.id === undefined) continue;
    const previous = before.shots.find((entry) => entry.id === shot.id);

    if (previous === undefined) continue;

    for (const field of fields)
      if (shot[field] !== previous[field]) pairs.push({ shot: shot.id, field });
  }

  return pairs;
}

function editedFields(
  book: Book,
  working: string,
  base: string,
  draft: Concept | undefined,
): EditedField[] {
  const pairs: EditedField[] = [];
  const stored = boardPlan(book.versions.find((entry) => entry.id === working));

  if (draft !== undefined && stored !== undefined) pairs.push(...shotPairs(draft, stored));
  const seen = new Set<string>();
  let id: string | undefined = working;

  while (id !== undefined && id !== base && !seen.has(id)) {
    seen.add(id);
    const version = book.versions.find((entry) => entry.id === id);

    if (version === undefined) break;
    const plan = boardPlan(version);

    const parent = boardPlan(
      version.parent === undefined
        ? undefined
        : book.versions.find((entry) => entry.id === version.parent),
    );

    if (
      plan !== undefined &&
      parent !== undefined &&
      version.manual === true &&
      version.origin !== "film"
    )
      pairs.push(...shotPairs(plan, parent));

    id = version.parent;
  }

  return pairs;
}

function uniquePairs(pairs: readonly EditedField[]): EditedField[] {
  const seen = new Set<string>();

  return pairs.filter(({ shot, field }) => {
    const key = `${shot}:${field}`;

    if (seen.has(key)) return false;
    seen.add(key);

    return true;
  });
}

function findMissing(book: Book, working: string, row: RowTarget): FoundEdits | undefined {
  if (working === row.version) return undefined;

  const workingVersion = book.versions.find((version) => version.id === working);
  const storedPlan = boardPlan(workingVersion);
  const rowVersion = book.versions.find((version) => version.id === row.version);

  if (workingVersion === undefined || storedPlan === undefined) return undefined;

  if (rowVersion === undefined || boardPlan(rowVersion) === undefined) return undefined;

  const rowChain = new Set(chainOf(book, row.version));

  const baseId = chainOf(book, working).find(
    (id) =>
      rowChain.has(id) &&
      boardPlan(book.versions.find((version) => version.id === id)) !== undefined,
  );

  if (baseId === undefined) return undefined;
  const draft = draftPlan(book, working);

  if (baseId === working && draft === undefined) return undefined;

  const basePlan = boardPlan(book.versions.find((version) => version.id === baseId));

  if (basePlan === undefined) return undefined;
  const workingPlan = draft ?? storedPlan;

  const pairs = uniquePairs(editedFields(book, working, baseId, draft)).filter(
    ({ shot: id, field }) => {
      const target: Shot | undefined = row.plan.shots.find((shot) => shot.id === id);
      const baseShot = basePlan.shots.find((shot) => shot.id === id);
      const workingShot = workingPlan.shots.find((shot) => shot.id === id);

      if (target === undefined || baseShot === undefined || workingShot === undefined) return false;

      return target[field] === baseShot[field] && target[field] !== workingShot[field];
    },
  );

  if (pairs.length === 0) return undefined;

  const edited = new Set(pairs.map((pair) => pair.shot));

  const shots = workingPlan.shots.flatMap((shot) =>
    shot.id !== undefined && edited.has(shot.id) ? [shot.id] : [],
  );

  if (shots.length === 0) return undefined;

  return { from: workingVersion, shots, count: pairs.length, pairs, workingPlan };
}

export function missingEdits(
  book: Book,
  working: string,
  row: RowTarget,
): Option.Option<MissingEdits> {
  const found = findMissing(book, working, row);

  return found === undefined
    ? Option.none()
    : Option.some({ from: found.from, shots: found.shots, count: found.count });
}

export function carryEdits(book: Book, working: string, row: RowTarget): Option.Option<Concept> {
  const found = findMissing(book, working, row);

  if (found === undefined) return Option.none();

  const updates = new Map<string, Partial<Record<TextField, string>>>();

  for (const { shot: id, field } of found.pairs) {
    const value = found.workingPlan.shots.find((shot) => shot.id === id)?.[field];

    if (value === undefined) continue;
    const current = updates.get(id) ?? {};

    current[field] = value;
    updates.set(id, current);
  }

  return Option.some({
    ...row.plan,
    shots: row.plan.shots.map((shot) => {
      const values = shot.id === undefined ? undefined : updates.get(shot.id);

      if (values === undefined) return shot;

      return {
        ...shot,
        ...(values.line !== undefined && { line: values.line }),
        ...(values.visual !== undefined && { visual: values.visual }),
        ...(values.purpose !== undefined && { purpose: values.purpose }),
      };
    }),
  });
}

export type RowOrigin = "film" | "duplicate" | "edit" | "option";

export interface RowTitleLabels {
  readonly copy: string;
  readonly option: (letter: string) => string;
}

export function rowOrigin(version: PlanVersion | undefined, book: Book): RowOrigin | undefined {
  if (version === undefined) return undefined;

  if (version.origin === "film") return "film";

  if (version.origin === "duplicate") return "duplicate";

  if (version.manual === true || version.origin === "edit" || version.origin === "copy")
    return "edit";

  const boards = book.versions.filter(
    (entry) =>
      entry.feedbackId === version.feedbackId &&
      entry.value.kind === "board" &&
      entry.manual !== true,
  );

  return boards.length > 1 ? "option" : undefined;
}

const optionLetter = (index: number) => {
  let n = index;
  let letter = "";

  do {
    letter = String.fromCharCode(65 + (n % 26)) + letter;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);

  return letter;
};

export function rowTitle(
  version: PlanVersion | undefined,
  book: Book,
  labels: RowTitleLabels,
): string {
  if (version === undefined) return "";
  const title = planTitle(version.value);

  const parent =
    version.parent === undefined
      ? undefined
      : book.versions.find((entry) => entry.id === version.parent);

  const parentTitle = parent === undefined ? undefined : planTitle(parent.value);

  if (version.origin === "film") return title;

  if (version.origin === "duplicate")
    return parentTitle === title ? `${title} · ${labels.copy}` : title;

  if (rowOrigin(version, book) === "option" && parentTitle === title)
    return `${title} · ${labels.option(optionLetter(version.index))}`;

  return title;
}
