import type { LiveFilm } from "./composition-clip.ts";
import type { PreparedShot } from "./composition-paint.ts";

export function posterKey(doc: LiveFilm, shots: PreparedShot[], index: number) {
  const edits = doc.editing ? JSON.stringify(shots.find((s) => s.until > index)?.scene.layers) : "";

  return `${doc.dir}:${doc.revision}:${index}:${edits}`;
}
