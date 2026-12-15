import { Option } from "effect";

const SAMPLE_RATE = 16_000;

export function insertTranscript(draft: string, start: number, end: number, transcript: string) {
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const separator = /[\p{L}\p{N}.,!?)]$/u.test(before) ? " " : "";
  const inserted = before + separator + transcript.trim();
  const space = /^[\p{L}\p{N}]/u.test(after) ? " " : "";

  return { body: inserted + space + after, cursor: inserted.length };
}

async function pcm(recording: Blob) {
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const decoded = await context.decodeAudioData(await recording.arrayBuffer());
  const samples = decoded.getChannelData(0);
  const output = new Int16Array(Math.min(samples.length, SAMPLE_RATE * 60));

  for (const [i, sample] of samples.subarray(0, output.length).entries()) {
    output[i] = Math.round(Math.min(32767, Math.max(-32768, sample * 32768)));
  }

  return new Uint8Array(output.buffer);
}

export async function recordRequest(
  signal: AbortSignal,
  requestMicrophone: () => Promise<boolean>,
  started: (stop: () => void, microphone: MediaStream) => void,
) {
  if (!(await requestMicrophone()) || signal.aborted) return Option.none<Uint8Array>();

  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  let recording: Blob;

  try {
    if (signal.aborted) return Option.none<Uint8Array>();

    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];

    const stop = () => {
      if (recorder.state === "recording") recorder.stop();
    };

    for (const media of document.querySelectorAll<HTMLMediaElement>("video, audio")) {
      if (!media.paused) media.pause();
    }

    const finished = new Promise<void>((resolve, reject) => {
      recorder.addEventListener("dataavailable", ({ data }) => chunks.push(data));
      recorder.addEventListener("stop", () => resolve());
      recorder.addEventListener("error", () => reject(new Error("Recording interrupted")));
      recorder.start();
    });

    const limit = window.setTimeout(stop, 60_000);
    signal.addEventListener("abort", stop, { once: true });
    started(stop, stream);

    try {
      await finished;
    } finally {
      window.clearTimeout(limit);
      signal.removeEventListener("abort", stop);
    }

    recording = new Blob(chunks, { type: recorder.mimeType });
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }

  return signal.aborted ? Option.none<Uint8Array>() : Option.some(await pcm(recording));
}
