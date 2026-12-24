import { Schema } from "effect";

import { GpuManifest, gpuMedia } from "../../../src/gpuManifest.ts";
import { GPU_API } from "../../../src/gpuProtocol.ts";
import { exportCompositionGpu } from "../lib/composition-gpu-export.ts";

function mediaUrl(kind: "source" | "caption", index: number) {
  if (index < 0) throw new Error("Missing GPU media");

  return new URL(`${GPU_API}/${kind}/${index}`, location.origin).href;
}

export async function render(signal: AbortSignal) {
  const response = await fetch(`${GPU_API}/manifest`, { signal, redirect: "error" });

  if (!response.ok) throw new Error("GPU job unavailable");
  const manifest = Schema.decodeUnknownSync(GpuManifest)(await response.json());
  const { sources, captions } = gpuMedia(manifest);

  const { bytes } = await exportCompositionGpu({
    ...manifest,
    signal,
    sourceUrl: (src) => mediaUrl("source", sources.indexOf(src)),
    captionUrl: (caption, width) =>
      mediaUrl("caption", width === manifest.film.width ? captions.indexOf(caption) : -1),
  });

  const sent = await fetch(`${GPU_API}/result`, {
    method: "POST",
    headers: { "content-type": "video/mp4" },
    body:
      bytes.buffer instanceof ArrayBuffer && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.slice().buffer,
    redirect: "error",
    signal,
  });

  if (!sent.ok) throw new Error("GPU result not accepted");
}
