import type { SeekRequest, SeekResult } from "./frame-seeker.ts";
import { VideoPackets } from "./video-packets.ts";

let packets: VideoPackets;

let opened: Promise<boolean>;

let pending: AbortController | undefined;

let release: ReturnType<typeof setTimeout> | undefined;

function failed() {
  postMessage({ failed: true } satisfies SeekResult);
}

async function seek(time: number, serial: number, signal: AbortSignal) {
  try {
    if (!(await opened) || signal.aborted) return;
    const frame = await packets.read(time, signal);

    if (signal.aborted) return frame?.close();

    if (!frame) return failed();
    postMessage({ serial, frame } satisfies SeekResult, { transfer: [frame] });
    release = setTimeout(() => packets.reset(), 3000);
  } catch {
    if (!signal.aborted) failed();
  } finally {
    if (pending?.signal === signal) pending = undefined;
  }
}

self.addEventListener("message", ({ data }: MessageEvent<SeekRequest>) => {
  if (data.type === "open") {
    packets = new VideoPackets(data.url);
    opened = packets.open().catch(() => false);
    void opened.then((ok) => {
      if (!ok) failed();
    });

    return;
  }

  if (pending) {
    pending.abort();
    pending = undefined;
    packets.reset();
  }

  if (data.type === "seek") {
    clearTimeout(release);
    pending = new AbortController();
    void seek(data.time, data.serial, pending.signal);
  }
});
