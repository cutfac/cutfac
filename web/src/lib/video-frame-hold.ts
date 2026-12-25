import { Option } from "effect";

const canvasFormats: ReadonlySet<VideoPixelFormat> = new Set(["RGBA", "RGBX", "BGRA", "BGRX"]);

// Chromium blanks a frame made from a worker canvas, clones included, once that worker
// terminates, so such a frame is redrawn on this thread and never kept as a clone.
export function holdFrame(frame: VideoFrame): Option.Option<VideoFrame> {
  if (frame.format === null || !canvasFormats.has(frame.format)) return Option.some(frame.clone());

  if (typeof OffscreenCanvas === "undefined") return Option.none();
  let canvas: OffscreenCanvas | undefined;

  try {
    const { displayWidth, displayHeight, timestamp, duration } = frame;
    canvas = new OffscreenCanvas(displayWidth, displayHeight);
    const context = canvas.getContext("2d", { alpha: false, colorSpace: "srgb" });

    if (!context) return Option.none();
    context.drawImage(frame, 0, 0, displayWidth, displayHeight);

    return Option.some(
      new VideoFrame(canvas, { timestamp, ...(duration !== null && { duration }) }),
    );
  } catch {
    return Option.none();
  } finally {
    if (canvas) canvas.width = 0;
  }
}
