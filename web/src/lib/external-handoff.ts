import type { ItemPointer } from "../api.ts";
import type { Target } from "./target.ts";

export interface ExternalHandoffInput {
  readonly itemId: string;
  readonly feedbackId: string;
  readonly requestNumber?: number | undefined;
  readonly note: string;
  readonly target?: Target | undefined;
  readonly pointers?: ReadonlyArray<ItemPointer> | undefined;
}

export interface SavedExternalHandoff {
  readonly itemId: string;
  readonly feedbackId: string;
  readonly prompt: string;
}

export function buildExternalHandoffPrompt(input: ExternalHandoffInput): string {
  const { itemId, feedbackId, requestNumber, note, target, pointers } = input;
  const number = requestNumber === undefined ? "" : ` #${requestNumber}`;

  const lines = [
    `Cutfac item ${JSON.stringify(itemId)}, request${number} (feedbackId: ${JSON.stringify(feedbackId)}).`,
  ];

  if (target && !target.lost) {
    const { start, end, region } = target;

    if (start !== undefined) lines.push(`Time: ${start}s${end === undefined ? "" : `–${end}s`}`);

    if (region) {
      const { at, x, y, w, h } = region;
      lines.push(`Box at ${at}s (frame fractions): x=${x}, y=${y}, w=${w}, h=${h}`);
    }
  }

  if (pointers?.length) {
    const ids = pointers.map(({ item }) => JSON.stringify(item.id));
    lines.push(`References (${pointers.length}): ${ids.join(", ")}`);
  }

  lines.push(
    `Request: ${note.trim()}`,
    "Call get_app_state and list_open_feedback. Find the saved request by item and feedbackId, make the edit, then call resolve_feedback with the result.",
  );

  return lines.join("\n");
}
