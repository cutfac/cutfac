import {
  PREVIEW_FRAMES,
  SCRUB_GRID,
  SCRUB_OVERVIEW,
  type ScrubRequest,
} from "../../../src/core/videoPreviewSchema.ts";
import { apiUrl, q } from "../api/client.ts";
import type { LiveFilm } from "./composition-clip.ts";
import { CompositionImages, type BitmapCache, type PaintRequest } from "./composition-images.ts";

type ScrubSource = Pick<LiveFilm, "id" | "assets">;

type Grid = typeof SCRUB_GRID | typeof SCRUB_OVERVIEW;

interface SheetRequest extends PaintRequest {
  grid: Grid;
}

export interface ScrubTile {
  image: ImageBitmap | HTMLImageElement;
  cell: number;
  width: number;
  height: number;
  columns: number;
}

async function sheet(url: string, signal: AbortSignal, request: SheetRequest) {
  const response = await fetch(url, {
    signal,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: request.body ?? null,
  });

  if (!response.ok) throw new Error("No scrub preview");
  const blob = await response.blob();
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(blob);
  const { columns, rows } = request.grid;

  if (
    bitmap.width % columns ||
    bitmap.height % rows ||
    bitmap.width > request.width ||
    bitmap.height > request.height
  ) {
    bitmap.close();
    throw new Error("Invalid scrub grid");
  }

  return bitmap;
}

function pageKey(id: string, src: string, stamp: string, grid: Grid, page: number) {
  return JSON.stringify([id, src, stamp, grid.seconds, page]);
}

function version(doc: ScrubSource, src: string) {
  const stamp = doc.assets[src];

  return stamp && stamp !== "missing" && !stamp.startsWith("sha256-") ? stamp : undefined;
}

export class ScrubFrames {
  readonly #pages: CompositionImages<ImageBitmap, SheetRequest>;
  #plan = "";
  #last: { at: number; now: number } | undefined;
  #speed = 0;
  #lead: ReturnType<typeof setTimeout> | undefined;

  constructor(
    ready: () => void,
    private readonly strip: (slot: number) => HTMLImageElement | undefined,
    sheets?: BitmapCache<ImageBitmap>,
  ) {
    this.#pages = new CompositionImages(sheet, ready, sheets ?? 48 * 1024 * 1024, 2);
  }

  #schedule(
    doc: ScrubSource,
    src: string,
    stamp: string,
    at: number,
    end: number,
    direction: number,
  ) {
    const overview = pageKey(
      doc.id,
      src,
      stamp,
      SCRUB_OVERVIEW,
      Math.floor(at / SCRUB_OVERVIEW.seconds),
    );

    const detailed =
      direction !== 0 &&
      this.#speed < 12 &&
      !this.#pages.get(overview) &&
      !this.#pages.pending(overview);

    const grid = detailed ? SCRUB_GRID : SCRUB_OVERVIEW;
    const { columns, rows, seconds, edge } = grid;
    const current = Math.floor(at / seconds);
    const key = pageKey(doc.id, src, stamp, grid, current);
    const plan = `${key}:${direction}`;

    if (plan === this.#plan) return;
    clearTimeout(this.#lead);
    this.#plan = plan;

    const run = () => {
      const requests: SheetRequest[] = [];

      const ahead = direction || 1;
      const remaining = ahead > 0 ? (current + 1) * seconds - at : at - current * seconds;

      const advance =
        !detailed &&
        direction !== 0 &&
        !this.#pages.get(key) &&
        !this.#pages.pending(key) &&
        remaining < this.#speed * 0.2 &&
        current + ahead >= 0 &&
        (current + ahead) * seconds < end;

      const first = advance ? current + ahead : current;
      const next = first + ahead;

      const pages = detailed
        ? [current, next, next + ahead]
        : [first, next >= 0 && next * seconds < end ? next : first - ahead];

      for (const page of pages) {
        if (page < 0 || page * seconds >= end) continue;

        const request: ScrubRequest = detailed
          ? { src, stamp, page }
          : { src, stamp, page, overview: true };

        requests.push({
          grid,
          key: pageKey(doc.id, src, stamp, grid, page),
          url: apiUrl("/api/item/composition/scrub" + q(doc.id)),
          body: JSON.stringify(request),
          width: edge * columns,
          height: edge * rows,
        });
      }

      this.#pages.plan(requests, new Set([key]));
    };

    if (direction) run();
    else this.#lead = setTimeout(run, 300);
  }

  warm(doc: ScrubSource, src: string, at: number, end: number) {
    const stamp = version(doc, src);

    if (stamp) this.#schedule(doc, src, stamp, at, end, 0);
  }

  get(
    doc: ScrubSource,
    src: string,
    at: number,
    end: number,
    direction = 0,
  ): ScrubTile | undefined {
    const stamp = version(doc, src);

    if (!stamp) return;

    const now = performance.now();
    const last = this.#last;

    if (!direction) this.#speed = 0;
    else if (last && at !== last.at) {
      const speed = (Math.abs(at - last.at) * 1000) / Math.max(8, now - last.now);
      this.#speed = this.#speed ? this.#speed * 0.67 + speed * 0.33 : speed;
    }

    if (!last || at !== last.at) this.#last = { at, now };

    if (direction) this.#schedule(doc, src, stamp, at, end, direction);

    for (const grid of [SCRUB_GRID, SCRUB_OVERVIEW]) {
      const { columns, rows, seconds } = grid;
      const page = Math.floor(at / seconds);
      const image = this.#pages.get(pageKey(doc.id, src, stamp, grid, page));

      if (!image) continue;
      const cells = rows * columns;
      const cell = Math.min(cells - 1, Math.round((at / seconds - page) * cells));

      return { image, cell, width: image.width / columns, height: image.height / rows, columns };
    }

    if (!direction || this.#speed < 12) return;
    const step = end / PREVIEW_FRAMES;
    const slot = Math.min(PREVIEW_FRAMES - 1, Math.floor(at / step));

    if (Math.abs(at - (slot + 0.5) * step) > Math.min(5, this.#speed * 0.095)) return;
    const image = this.strip(slot);

    if (image)
      return { image, cell: 0, width: image.naturalWidth, height: image.naturalHeight, columns: 1 };
  }

  release() {
    this.#last = undefined;
    this.#speed = 0;

    if (!this.#plan) return;
    clearTimeout(this.#lead);
    this.#plan = "";
    this.#pages.plan([], new Set());
  }

  dispose() {
    this.release();
    this.#pages.dispose();
  }
}

export function drawScrubFrame(
  ctx: CanvasRenderingContext2D,
  preview: ScrubTile,
  width: number,
  height: number,
) {
  const { image, cell, width: w, height: h, columns } = preview;
  const scale = Math.max(width / w, height / h);
  ctx.drawImage(
    image,
    (cell % columns) * w,
    Math.floor(cell / columns) * h,
    w,
    h,
    (width - w * scale) / 2,
    (height - h * scale) / 2,
    w * scale,
    h * scale,
  );
}
