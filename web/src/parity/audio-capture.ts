export interface VideoCallback {
  readonly now: number;
  readonly expectedDisplayTime: number;
  readonly mediaTime: number;
  readonly presentedFrames: number;
  readonly element: number;
}

export interface AudioStart {
  readonly audioStart: number;
  readonly sampleRate: number;
}

export interface AudioCaptureResult {
  readonly wavBase64: string;
  readonly audioStart: number;
  readonly sampleRate: number;
  readonly sampleCount: number;
  readonly rms: number;
  readonly peak: number;
}

interface TrackedVideo {
  readonly element: HTMLVideoElement;
  readonly index: number;
  source?: MediaElementAudioSourceNode;
}

interface OutputTime {
  readonly contextTime: number;
  readonly performanceTime: number;
}

interface WorkletChunk {
  readonly type: "chunk";
  readonly serial: number;
  readonly samples: ArrayBuffer;
}

interface WorkletStarted {
  readonly type: "started";
  readonly serial: number;
  readonly contextTime: number;
}

interface WorkletStopped {
  readonly type: "stopped";
  readonly serial: number;
}

type WorkletMessage = WorkletChunk | WorkletStarted | WorkletStopped;

const WORKLET_SOURCE = `
class ParityCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = false;
    this.started = false;
    this.serial = 0;
    this.port.onmessage = (event) => {
      const message = event.data;
      if (message.type === "start") {
        this.active = true;
        this.started = false;
        this.serial = message.serial;
      } else if (message.type === "stop") {
        this.active = false;
        this.port.postMessage({ type: "stopped", serial: message.serial });
      }
    };
  }
  process(inputs, outputs) {
    const output = outputs[0];
    if (output) for (const channel of output) channel.fill(0);
    if (!this.active) return true;
    if (!this.started) {
      this.started = true;
      this.port.postMessage({ type: "started", serial: this.serial, contextTime: currentTime });
    }
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const first = input[0];
    if (!first) return true;
    const mono = new Float32Array(first.length);
    for (let channel = 0; channel < input.length; channel++) {
      const data = input[channel];
      for (let i = 0; i < mono.length; i++) mono[i] += data[i] / input.length;
    }
    this.port.postMessage(
      { type: "chunk", serial: this.serial, samples: mono.buffer },
      [mono.buffer],
    );
    return true;
  }
}
registerProcessor("parity-capture", ParityCaptureProcessor);
`;

const tracked: TrackedVideo[] = [];

let installed = false;

let callbacks: VideoCallback[] = [];

let collecting = false;

let context: AudioContext | undefined;

let recorder: AudioWorkletNode | undefined;

let setup: Promise<void> | undefined;

let serial = 0;

let chunks: Float32Array[] = [];

let pendingStarted: ((contextTime: number) => void) | undefined;

let pendingStopped: (() => void) | undefined;

let audioStart = 0;

function track(element: HTMLVideoElement): void {
  const entry: TrackedVideo = { element, index: tracked.length };

  tracked.push(entry);

  const watch = () => {
    element.requestVideoFrameCallback((now, metadata) => {
      if (collecting)
        callbacks.push({
          now,
          expectedDisplayTime: metadata.expectedDisplayTime,
          mediaTime: metadata.mediaTime,
          presentedFrames: metadata.presentedFrames,
          element: entry.index,
        });

      watch();
    });
  };

  watch();
}

export function installMediaTracking(): void {
  if (installed) return;
  installed = true;

  // SAFETY: the bound native createElement has the same call shape the wrapper forwards.
  const create = document.createElement.bind(document) as (
    tagName: string,
    options?: ElementCreationOptions,
  ) => HTMLElement;

  const wrapped = (tagName: string, options?: ElementCreationOptions): HTMLElement => {
    const element = create(tagName, options);

    if (tagName.toLowerCase() === "video" && element instanceof HTMLVideoElement) track(element);

    return element;
  };

  // SAFETY: the wrapper keeps createElement's runtime behavior for every tag name.
  document.createElement = wrapped as typeof document.createElement;
}

export function beginVideoCallbacks(): void {
  callbacks = [];
  collecting = true;
}

export function endVideoCallbacks(): ReadonlyArray<VideoCallback> {
  collecting = false;

  return callbacks;
}

function outputTimestamp(ctx: AudioContext): OutputTime {
  const timestamp = ctx.getOutputTimestamp();
  const performanceTime = timestamp.performanceTime;
  const contextTime = timestamp.contextTime;

  if (
    performanceTime !== undefined &&
    contextTime !== undefined &&
    performanceTime > 0 &&
    contextTime > 0 &&
    Number.isFinite(performanceTime) &&
    Number.isFinite(contextTime)
  )
    return { contextTime, performanceTime };

  return { contextTime: ctx.currentTime, performanceTime: performance.now() };
}

function onWorkletMessage(event: MessageEvent<WorkletMessage>): void {
  const message = event.data;

  if (message.type === "started") {
    if (message.serial === serial) pendingStarted?.(message.contextTime);

    return;
  }

  if (message.type === "stopped") {
    if (message.serial === serial) pendingStopped?.();

    return;
  }

  if (message.serial === serial) chunks.push(new Float32Array(message.samples));
}

async function ensureAudio(): Promise<{ ctx: AudioContext; node: AudioWorkletNode }> {
  if (context === undefined) {
    const created = new AudioContext({ sampleRate: 48000 });

    context = created;
    setup = (async () => {
      const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "text/javascript" }));

      try {
        await created.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }

      const node = new AudioWorkletNode(created, "parity-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });

      node.port.addEventListener("message", onWorkletMessage);
      node.port.start();
      node.connect(created.destination);
      recorder = node;
    })();
  }

  await setup;

  const ctx = context;
  const node = recorder;

  if (ctx === undefined || node === undefined) throw new Error("Audio capture could not start");

  for (const entry of tracked) {
    if (entry.source !== undefined) continue;
    const source = ctx.createMediaElementSource(entry.element);

    source.connect(node);
    entry.source = source;
  }

  if (ctx.state !== "running") await ctx.resume();

  return { ctx, node };
}

const wait = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms));

export async function startAudioCapture(): Promise<AudioStart> {
  const { ctx, node } = await ensureAudio();
  const current = ++serial;

  chunks = [];

  const started = new Promise<number>((resolve) => {
    pendingStarted = resolve;
  });

  const timeout = new Promise<"timeout">((resolve) => {
    void setTimeout(() => resolve("timeout"), 3000);
  });

  node.port.postMessage({ type: "start", serial: current }, []);

  const result = await Promise.race([started, timeout]);

  if (result === "timeout")
    throw new Error(
      `Audio capture did not start within 3s (${tracked.length} tracked media elements, ${tracked.filter((entry) => entry.source !== undefined).length} connected)`,
    );

  pendingStarted = undefined;
  const map = outputTimestamp(ctx);

  audioStart = map.performanceTime + (result - map.contextTime) * 1000;

  return { audioStart, sampleRate: ctx.sampleRate };
}

export async function stopAudioCapture(): Promise<AudioCaptureResult> {
  const ctx = context;
  const node = recorder;

  if (ctx === undefined || node === undefined) throw new Error("Audio capture was not started");
  const current = serial;

  const stopped = new Promise<void>((resolve) => {
    pendingStopped = resolve;
  });

  node.port.postMessage({ type: "stop", serial: current }, []);
  await Promise.race([stopped, wait(1000)]);
  pendingStopped = undefined;

  let total = 0;

  for (const chunk of chunks) total += chunk.length;
  const samples = new Float32Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    samples.set(chunk, offset);
    offset += chunk.length;
  }

  chunks = [];

  let peak = 0;
  let sum = 0;

  for (const sample of samples) {
    const magnitude = Math.abs(sample);

    if (magnitude > peak) peak = magnitude;
    sum += sample * sample;
  }

  const wav = encodeWav(samples, ctx.sampleRate);

  return {
    wavBase64: encodeBase64(wav),
    audioStart,
    sampleRate: ctx.sampleRate,
    sampleCount: samples.length,
    rms: total === 0 ? 0 : Math.sqrt(sum / total),
    peak,
  };
}

function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++)
      view.setUint8(offset + index, value.charCodeAt(index));
  };

  text(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, dataSize, true);

  for (let index = 0; index < samples.length; index++) {
    const value = Math.max(-1, Math.min(1, samples[index] ?? 0));

    view.setInt16(44 + index * 2, Math.round(value * 32767), true);
  }

  return new Uint8Array(buffer);
}

function encodeBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  const parts: string[] = [];

  for (let offset = 0; offset < bytes.length; offset += chunk) {
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + chunk));
    let binary = "";

    for (let index = 0; index < slice.length; index++)
      binary += String.fromCharCode(slice[index] ?? 0);
    parts.push(binary);
  }

  return btoa(parts.join(""));
}
