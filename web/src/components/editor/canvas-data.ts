import { Option } from "effect";

import type { CanvasTarget } from "../../../../src/core/canvasChange.ts";
import { isFigure } from "../../../../src/core/canvasFigure.ts";
import type { DuplicateMove } from "../../../../src/core/canvasPlace.ts";
import type { CreativeRequest } from "../../../../src/core/creative.ts";
import type { Planning } from "../../../../src/core/planning.ts";
import {
  canvasOf,
  rowsOf,
  type CanvasItem,
  type CanvasOp,
  type PlanningCanvas,
} from "../../../../src/core/planningCanvas.ts";
import type { EditInput, Feedback, ItemPointer } from "../../api/items.ts";
import type { Concept, StoryPick, StoryTarget, StoryboardEdit } from "../../lib/storyboard.ts";
import type { RowPlace } from "./canvas-board.ts";

export type Payload =
  | { creative: CreativeRequest; canvas?: CanvasTarget }
  | { storyboard: StoryboardEdit; canvas?: CanvasTarget }
  | { canvas: CanvasTarget };

/**
 * Moves that make room, each guarded by the rev its item had on `canvas`, the board the moves were
 * read from, so an item changed since is left alone and the whole push is refused.
 */
export function roomMoves(canvas: PlanningCanvas, moves: ReadonlyArray<DuplicateMove>): CanvasOp[] {
  const revs = new Map(canvas.items.map((item) => [item.id, item.rev ?? 0]));

  return moves.flatMap(({ id, x, y }): CanvasOp[] => {
    const rev = revs.get(id);

    return rev === undefined ? [] : [{ op: "move", id, x, y, expected: { rev } }];
  });
}

export function rowPlaceIn(book: Planning, id: string): RowPlace | undefined {
  const row = rowsOf(canvasOf(book)).find((entry) => entry.id === id);

  return row === undefined ? undefined : { id: row.id, x: row.x, y: row.y };
}

export function rowPlan(book: Planning, version: string): Concept | undefined {
  const draft = book.drafts.find((d) => d.base === version && d.value.kind === "board");

  if (draft?.value.kind === "board") return draft.value.plan;
  const saved = book.versions.find((v) => v.id === version);

  return saved?.value.kind === "board" ? saved.value.plan : undefined;
}

export type SelectionItemKind = CanvasItem["kind"];

export interface SelectionItemCount {
  readonly id: string;
  readonly kind: SelectionItemKind;
  readonly cuts?: number;
}

export interface SelectionCounts {
  readonly notes: number;
  readonly references: number;
  readonly cuts: number;
  readonly rows: number;
  readonly figures: number;
}

export interface SelectionChipLabels {
  notes: (count: number) => string;
  references: (count: number) => string;
  cuts: (count: number) => string;
  rows: (count: number) => string;
  figures: (count: number) => string;
}

export function selectionCounts(
  items: ReadonlyArray<SelectionItemCount>,
  selected: readonly string[],
  storyCuts: number,
): SelectionCounts {
  const ids = new Set(selected);
  let notes = 0;
  let references = 0;
  let cuts = storyCuts;
  let rows = 0;
  let figures = 0;

  for (const item of items) {
    if (!ids.has(item.id)) continue;

    switch (item.kind) {
      case "note":
        notes += 1;
        break;
      case "reference":
        references += 1;
        break;
      case "cut":
        cuts += 1;
        break;
      case "row":
        rows += 1;
        cuts += item.cuts ?? 0;
        break;
      case "rect":
      case "ellipse":
      case "arrow":
      case "line":
      case "text":
        figures += 1;
        break;
    }
  }

  return { notes, references, cuts, rows, figures };
}

export function selectionChip(counts: SelectionCounts, labels: SelectionChipLabels): string {
  const parts: string[] = [];

  if (counts.notes > 0) parts.push(labels.notes(counts.notes));

  if (counts.references > 0) parts.push(labels.references(counts.references));

  if (counts.cuts > 0) parts.push(labels.cuts(counts.cuts));

  if (counts.rows > 0) parts.push(labels.rows(counts.rows));

  if (counts.figures > 0) parts.push(labels.figures(counts.figures));

  return parts.join(" · ");
}

/** A selection of figures only, in a cut or on the canvas; its prompt waits to be clicked. */
export function figureSelection(
  canvas: PlanningCanvas,
  target: StoryTarget | undefined,
  items: readonly string[],
): boolean {
  if (target !== undefined) return target.figures !== undefined && items.length === 0;
  const byId = new Map(canvas.items.map((item) => [item.id, item]));

  return (
    items.length > 0 &&
    items.every((id) => {
      const item = byId.get(id);

      return item !== undefined && isFigure(item);
    })
  );
}

/** The chip for figures selected inside one cut, or none for any other selection. */
export function cutFiguresChip(
  target: StoryTarget | undefined,
  items: readonly string[],
  label: (cut: number, count: number) => string,
): Option.Option<string> {
  if (target?.figures === undefined || items.length > 0) return Option.none();

  return Option.some(label(target.selected[0], target.figures.length));
}

export function selectionItems(
  canvas: PlanningCanvas,
  book: Planning,
  activeKey: string,
  activeCuts: number,
): SelectionItemCount[] {
  return canvas.items.map((item): SelectionItemCount => {
    if (item.kind !== "row") return { id: item.id, kind: item.kind };

    const cuts =
      item.version === activeKey ? activeCuts : (rowPlan(book, item.version)?.shots.length ?? 0);

    return { id: item.id, kind: "row", cuts };
  });
}

type PageFeedbackEntry = Pick<Feedback, "id" | "canvas" | "storyboard">;

function leadsPage(
  entry: Pick<Feedback, "id" | "canvas" | "storyboard">,
  versioned: (feedbackId: string) => boolean,
): boolean {
  if (entry.canvas === undefined || entry.storyboard !== undefined) return true;

  return versioned(entry.id);
}

export function pageFeedback<F extends PageFeedbackEntry>(
  feedback: readonly F[],
  pick: StoryPick | null | undefined,
  versions: ReadonlyArray<{ readonly feedbackId: string }>,
) {
  const ids = new Set(versions.map((version) => version.feedbackId));
  const versioned = (feedbackId: string) => ids.has(feedbackId);
  const selected = pick ? feedback.find((entry) => entry.id === pick.id) : undefined;
  let activePick: StoryPick | null | undefined = pick;

  if (selected !== undefined && !leadsPage(selected, versioned)) {
    const back = pick?.back;

    const backEntry =
      back === undefined ? undefined : feedback.find((entry) => entry.id === back.id);

    activePick =
      back !== undefined && backEntry !== undefined && leadsPage(backEntry, versioned)
        ? back
        : undefined;
  }

  return {
    pick: activePick,
    last: feedback.findLast((entry) => leadsPage(entry, versioned)),
  };
}

export function filterCanvasIds(
  items: ReadonlyArray<Pick<CanvasItem, "id">>,
  selected: readonly string[],
): string[] {
  const ids = new Set(items.map((item) => item.id));

  return selected.filter((id) => ids.has(id));
}

/** What tells one attachment from another: a part's staged frame changes nothing. */
function pointerIdentity({ item, part }: ItemPointer) {
  const video = [item.id, item.created ?? null];

  if (part === undefined) return video;
  const { key, revision, timecode, end, region, shot } = part;
  const box = region && [region.x, region.y, region.w, region.h, region.at];

  const cut = shot && [
    shot.production,
    shot.shot,
    shot.number,
    shot.rest?.map((entry) => [entry.shot, entry.number]) ?? null,
    shot.piece ? [shot.piece.index, shot.piece.count] : null,
  ];

  return [...video, [key, revision, timecode ?? null, end ?? null, box ?? null, cut ?? null]];
}

export function requestFingerprint(itemId: string, input: EditInput): string {
  return JSON.stringify([
    itemId,
    input.body,
    input.agent,
    input.delivery,
    input.model,
    input.effort,
    input.revision,
    input.media,
    input.timecode,
    input.end,
    input.region,
    input.shot,
    input.attachments,
    input.variants,
    input.locale,
    input.storyboard,
    input.creative,
    input.canvas,
    ...(input.pointers?.length ? [input.pointers.map(pointerIdentity)] : []),
  ]);
}

const MAX_REQUEST_KEYS = 20;

export function requestKeyFor(
  keys: Map<string, string>,
  fingerprint: string,
  create: () => string,
): string {
  const existing = keys.get(fingerprint);

  if (existing !== undefined) return existing;

  const created = create();

  if (keys.size >= MAX_REQUEST_KEYS) {
    const oldest = keys.keys().next().value;

    if (oldest !== undefined) keys.delete(oldest);
  }

  keys.set(fingerprint, created);

  return created;
}

export function releaseRequestKey(keys: Map<string, string>, fingerprint: string) {
  keys.delete(fingerprint);
}
