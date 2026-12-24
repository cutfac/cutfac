import type { LiveFilm } from "./composition-clip.ts";
import type { PreparedShot } from "./composition-paint.ts";

export function posterKey(doc: LiveFilm, shots: PreparedShot[], index: number) {
  const shot = shots.find((s) => s.until > index);
  const { width, height, fps } = doc.film;

  return JSON.stringify([
    doc.dir,
    doc.revision,
    width,
    height,
    fps,
    index,
    shot?.from,
    shot?.scene,
    shot?.basis.stamps,
  ]);
}
