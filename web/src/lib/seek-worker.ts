import type { SeekRequest, SeekResult } from "./frame-seeker.ts";
import { VideoPackets } from "./video-packets.ts";

let packets: VideoPackets | undefined;

let ready = false;

let pending: Extract<SeekRequest, { type: "seek" }> | undefined;

let active: AbortController | undefined;

let posted = false;

let outstanding = 0;

function failed(serial: number) {
  postMessage({ failed: true, serial } satisfies SeekResult);
}

function cancel() {
  if (pending) failed(pending.serial);
  pending = undefined;
  active?.abort();
}

async function pump() {
  if (!ready || !packets || !pending || active) return;
  const { time, serial } = pending;
  const source = packets;
  pending = undefined;

  // Allow one cancelled result in transit, but don't queue more video behind a stalled board.
  if (outstanding >= 2) return failed(serial);
  active = new AbortController();
  const { signal } = active;
  let frame: VideoFrame | undefined;

  try {
    frame = await source.read(time, signal);

    // A cancelled serial still gets a terminal reply, never a source-wide failure.
    if (signal.aborted || !frame) return failed(serial);
    postMessage({ serial, frame } satisfies SeekResult, { transfer: [frame] });
    posted = true;
    outstanding++;
    frame = undefined;
  } catch {
    failed(serial);
  } finally {
    frame?.close();
    active = undefined;
    void pump();
  }
}

async function open(url: string) {
  packets?.dispose();
  ready = false;
  const source = new VideoPackets(url);
  packets = source;
  const ok = await source.open().catch(() => false);

  if (source !== packets) return;

  if (!ok) {
    source.dispose();
    packets = undefined;
    pending = undefined;
    postMessage({ failed: true } satisfies SeekResult);

    return;
  }

  ready = true;
  void pump();
}

self.addEventListener("message", ({ data }: MessageEvent<SeekRequest>) => {
  // FrameSeeker sends cancel for an unresolved request and closes a received picture locally.
  // A seek after a post without an intervening cancel therefore acknowledges all earlier posts.
  if (posted && data.type === "seek") outstanding = 0;
  posted = false;
  cancel();

  if (data.type === "open") void open(data.url);
  else if (data.type === "seek") {
    pending = data;
    void pump();
  }
});
