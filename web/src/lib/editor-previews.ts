import { BitmapCache, PREVIEW_BYTES } from "./composition-images.ts";
import { PreviewFrames } from "./preview-frames.ts";

// About 40 exact frames of a Retina preview (470x836 at 1.6 MB), so revisiting 30 seek positions stays cached.
const FOOTAGE_BYTES = 64 * 1024 * 1024;

export class EditorPreviews {
  readonly posters = new PreviewFrames(24 * 1024 * 1024);
  readonly footage = new PreviewFrames(FOOTAGE_BYTES);
  readonly layers = new BitmapCache<ImageBitmap>(PREVIEW_BYTES * 0.75);
  readonly sheets = new BitmapCache<ImageBitmap>(48 * 1024 * 1024);

  dispose() {
    this.layers.dispose();
    this.footage.dispose();
    this.posters.dispose();
    this.sheets.dispose();
  }
}
