import type { Item } from "./items.ts";

// While making variants the agent overwrites the live files, even before saving the first take.
export const liveTakes = (item: Pick<Item, "doc">, output: string | undefined) =>
  new Set(
    item.doc.feedback
      .filter(
        (f) =>
          f.status === "open" &&
          f.waiting === undefined &&
          f.decision === undefined &&
          f.variants !== undefined &&
          ((f.variants.wanted ?? 1) > 1 || f.variants.saved.length > 0),
      )
      .map((f) => f.media ?? f.variants?.media ?? output),
  );
