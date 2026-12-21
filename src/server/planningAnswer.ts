import type { Planning } from "../core/planning.ts";
import { canvasOf } from "../core/planningCanvas.ts";

/** A planning write's answer: the plan as `planningDetail` serves it, and its token on disk. */
export const planningAnswer = ({ book, revision }: { book: Planning; revision: string }) => ({
  planning: { ...book, canvas: canvasOf(book) },
  revision,
});
