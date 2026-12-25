import { Schema } from "effect";

import { GpuWork, gpuMedia } from "../../../src/gpuManifest.ts";
import { GPU_SEGMENT_BYTES, GPU_SEGMENT_TOO_LARGE, gpuJobPath } from "../../../src/gpuProtocol.ts";
import { exportCompositionGpu } from "../lib/composition-gpu-export.ts";
import { probeGpuProfile } from "../lib/gpu/gpu-export.ts";

function mediaUrl(id: number, kind: "source" | "caption", index: number) {
  if (index < 0) throw new Error("Missing GPU media");

  return new URL(gpuJobPath(`${kind}/${index}`, id), location.origin).href;
}

export async function render(id: number, signal: AbortSignal) {
  const response = await fetch(gpuJobPath("manifest", id), {
    signal,
    redirect: "error",
    cache: "no-store",
  });

  if (!response.ok) throw new Error("GPU job unavailable");
  const manifest = Schema.decodeUnknownSync(GpuWork)(await response.json());
  signal.throwIfAborted();

  if (!("film" in manifest)) return probeGpuProfile(manifest);
  const { sources, captions } = gpuMedia(manifest);

  const { bytes, stats } = await exportCompositionGpu({
    ...manifest,
    signal,
    sourceUrl: (src) => mediaUrl(id, "source", sources.indexOf(src)),
    captionUrl: (caption, width) =>
      mediaUrl(id, "caption", width === manifest.film.width ? captions.indexOf(caption) : -1),
  });

  if (bytes.byteLength > GPU_SEGMENT_BYTES) throw new RangeError(GPU_SEGMENT_TOO_LARGE);

  const sent = await fetch(gpuJobPath("result", id), {
    method: "POST",
    headers: { "content-type": "video/mp4" },
    body:
      bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.slice().buffer,
    redirect: "error",
    signal,
  });

  if (sent.status === 413) throw new RangeError(GPU_SEGMENT_TOO_LARGE);

  if (sent.status !== 204) throw new Error("GPU result not accepted");

  return stats.profile;
}
