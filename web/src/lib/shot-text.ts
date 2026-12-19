import type { Shot } from "./storyboard.ts";

export const shotHeadline = (shot: Pick<Shot, "purpose" | "visual">) =>
  shot.purpose.trim() || shot.visual;
