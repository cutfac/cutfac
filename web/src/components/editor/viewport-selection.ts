import type { StoryTarget } from "../../lib/storyboard.ts";

export interface ViewportShot {
  readonly id: string;
  readonly number: number;
}

export interface ViewportSelection {
  readonly cuts: readonly string[];
  readonly anchor: readonly string[];
}

export function viewportSelection(
  shots: readonly ViewportShot[],
  selection: Pick<StoryTarget, "selected"> | undefined,
  items: readonly string[],
  nodeIds: readonly string[],
): ViewportSelection {
  const cuts = selection
    ? shots.flatMap((shot) => (selection.selected.includes(shot.number) ? [shot.id] : []))
    : [];

  const picked = new Set(items);

  const itemNodes = nodeIds.filter((id) => {
    const separator = id.indexOf(":");

    if (separator < 0) return false;
    const kind = id.slice(0, separator);

    return (kind === "row" || kind === "free") && picked.has(id.slice(separator + 1));
  });

  return { cuts, anchor: [...cuts, ...itemNodes] };
}
