import { BitmapCache, PREVIEW_BYTES } from "./composition-images.ts";
import { PreviewFrames } from "./preview-frames.ts";

export class EditorPreviews {
  readonly posters = new PreviewFrames(24 * 1024 * 1024);
  readonly footage = new PreviewFrames(PREVIEW_BYTES / 4);
  readonly layers = new BitmapCache<ImageBitmap>(PREVIEW_BYTES * 0.75);
  readonly sheets = new BitmapCache<ImageBitmap>(48 * 1024 * 1024);

  dispose() {
    this.layers.dispose();
    this.footage.dispose();
    this.posters.dispose();
    this.sheets.dispose();
  }
}
