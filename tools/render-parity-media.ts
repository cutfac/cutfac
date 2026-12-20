import { Effect, Stream } from "effect";

import { ffmpeg } from "../src/core/media.ts";
import { runChecked } from "../src/core/process.ts";

export const MEDIA_FILES = [
  "bar24.mp4",
  "bar2997.mp4",
  "bar30.mp4",
  "bar601.mp4",
  "barhlg.mp4",
  "barpq.mp4",
  "silent1080.mp4",
  "sync30.mp4",
  "tone.m4a",
  "badge.png",
] as const;

export type MediaName = (typeof MEDIA_FILES)[number];

const WIDTH = 720;

const HEIGHT = 1280;

const SAMPLE_RATE = 48000;

const BARCODE = String.raw`format=yuv420p,geq=lum='if(lt(Y\,64)\,if(mod(floor(N/pow(2\,floor(X*12/W)))\,2)\,235\,16)\,lum(X\,Y))':cb='if(lt(Y\,64)\,128\,cb(X\,Y))':cr='if(lt(Y\,64)\,128\,cr(X\,Y))'`;

const TAGS_709 = "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709";

const TAGS_601 =
  "setparams=range=tv:colorspace=smpte170m:color_primaries=smpte170m:color_trc=smpte170m";

const TAGS_HLG =
  "setparams=range=limited:colorspace=bt2020nc:color_primaries=bt2020:color_trc=arib-std-b67";

const TAGS_PQ =
  "setparams=range=limited:colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084";

const X264 = [
  "-c:v",
  "libx264",
  "-preset",
  "ultrafast",
  "-crf",
  "18",
  "-pix_fmt",
  "yuv420p",
  "-g",
  "30",
];

function pcmChunks(samples: Int16Array, chunk = 4800) {
  const bytes = new Uint8Array(samples.buffer);
  const count = Math.ceil(bytes.length / (chunk * 2));

  return Stream.fromIterable(
    Array.from({ length: count }, (_, index) => {
      const at = index * chunk * 2;

      return bytes.subarray(at, Math.min(bytes.length, at + chunk * 2));
    }),
  );
}

function tonePcm(seconds: number) {
  const count = Math.round(seconds * SAMPLE_RATE);
  const samples = new Int16Array(count);

  for (let i = 0; i < count; i++) {
    const t = i / SAMPLE_RATE;
    let value = Math.sin(2 * Math.PI * 330 * t) * 0.35;

    if (t - Math.floor(t) < 0.02) value += Math.sin(2 * Math.PI * 1000 * t) * 0.5;
    samples[i] = Math.max(-32767, Math.min(32767, Math.round(value * 32767)));
  }

  return samples;
}

function syncPcm(frames: number, fps: number) {
  const total = Math.round((frames * 48000) / fps);
  const seconds = total / 48000;
  const samples = new Int16Array(total);
  const burst = 960;

  for (let second = 0; second < Math.ceil(seconds); second++) {
    const start = second * 48000;

    if (start >= total) break;

    for (let i = 0; i < Math.min(burst, total - start); i++) {
      const phase = (2 * Math.PI * 1000 * i) / 48000;

      samples[start + i] = Math.round(Math.sin(phase) * 16384);
    }
  }

  return samples;
}

const generateSync = (destination: string) =>
  Effect.gen(function* () {
    const frames = 240;
    const seconds = 8;
    const samples = syncPcm(frames, 30);
    const filter = `${BARCODE},drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='eq(mod(n,30),0)'`;

    yield* runChecked(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=c=black:s=${WIDTH}x${HEIGHT}:r=30:d=${seconds + 1}`,
        "-f",
        "s16le",
        "-ar",
        "48000",
        "-ac",
        "1",
        "-i",
        "pipe:0",
        "-vf",
        filter,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-frames:v",
        String(frames),
        ...X264,
        "-r",
        "30",
        "-bf",
        "0",
        "-video_track_timescale",
        "30",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "1",
        "-movflags",
        "+faststart",
        destination,
      ],
      { stdin: pcmChunks(samples) },
    );
  });

const generateTone = (destination: string) =>
  runChecked(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-f",
      "s16le",
      "-ar",
      String(SAMPLE_RATE),
      "-ac",
      "1",
      "-i",
      "pipe:0",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      String(SAMPLE_RATE),
      destination,
    ],
    { stdin: pcmChunks(tonePcm(6)) },
  );

const generateBadge = (destination: string) =>
  ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=c=0x2a9d8f:s=200x120,format=rgba,drawbox=x=0:y=0:w=200:h=120:color=white@1:t=6,drawbox=x=24:y=24:w=152:h=72:color=0xe9c46a@1:t=fill",
    "-frames:v",
    "1",
    "-update",
    "1",
    destination,
  ]);

const generateClip = (
  destination: string,
  options: {
    readonly source: "testsrc2" | "smptehdbars";
    readonly rate: string;
    readonly seconds: number;
    readonly audio?: { readonly frequency: number; readonly sampleRate: number };
    readonly bf?: number;
    readonly tags: string;
  },
) =>
  Effect.gen(function* () {
    const { source, rate, seconds, audio, bf = 0, tags } = options;

    const args = [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      `${source}=s=${WIDTH}x${HEIGHT}:r=${rate}:d=${seconds}`,
    ];

    if (audio !== undefined) {
      args.push(
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=${audio.frequency}:sample_rate=${audio.sampleRate}:duration=${seconds}`,
      );
    }

    args.push("-vf", `${BARCODE},${tags}`);

    if (audio !== undefined)
      args.push("-c:a", "aac", "-b:a", "192k", "-ar", String(audio.sampleRate));

    args.push(...X264, "-bf", String(bf), "-movflags", "+faststart");

    const timescale = rate.includes("/") ? (rate.split("/")[0] ?? "30") : rate;

    args.push("-t", String(seconds), "-video_track_timescale", timescale, destination);

    yield* ffmpeg(args);
  });

// Chromium on Linux has no HEVC decoder, so the HDR sources use VP9 profile 2 to stay 10-bit
// BT.2020 HLG/PQ while remaining decodable in the preview on every runner.
const generateHdr = (destination: string, tags: string) =>
  ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `smptehdbars=s=${WIDTH}x${HEIGHT}:r=30:d=3`,
    "-vf",
    `${BARCODE},format=yuv420p10le,${tags}`,
    "-c:v",
    "libvpx-vp9",
    "-profile:v",
    "2",
    "-pix_fmt",
    "yuv420p10le",
    "-deadline",
    "realtime",
    "-cpu-used",
    "8",
    "-b:v",
    "0",
    "-crf",
    "28",
    "-g",
    "30",
    "-t",
    "3",
    "-movflags",
    "+faststart",
    destination,
  ]);

export const generateMedia = Effect.fn("renderParityMedia.generate")(function* (
  destination: string,
  name: MediaName,
) {
  switch (name) {
    case "bar24.mp4":
      yield* generateClip(destination, {
        source: "testsrc2",
        rate: "24",
        seconds: 6,
        audio: { frequency: 440, sampleRate: 48000 },
        tags: TAGS_709,
      });
      break;
    case "bar2997.mp4":
      yield* generateClip(destination, {
        source: "testsrc2",
        rate: "30000/1001",
        seconds: 6,
        audio: { frequency: 660, sampleRate: 44100 },
        bf: 2,
        tags: TAGS_709,
      });
      break;
    case "bar30.mp4":
      yield* generateClip(destination, {
        source: "testsrc2",
        rate: "30",
        seconds: 6,
        audio: { frequency: 550, sampleRate: 48000 },
        tags: TAGS_709,
      });
      break;
    case "bar601.mp4":
      yield* generateClip(destination, {
        source: "smptehdbars",
        rate: "30",
        seconds: 3,
        tags: TAGS_601,
      });
      break;
    case "barhlg.mp4":
      yield* generateHdr(destination, TAGS_HLG);
      break;
    case "barpq.mp4":
      yield* generateHdr(destination, TAGS_PQ);
      break;
    case "silent1080.mp4":
      yield* ffmpeg([
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=1080x1920:r=30:d=3",
        "-f",
        "lavfi",
        "-i",
        "color=s=1080x64:r=30:d=3",
        "-filter_complex",
        `[1:v]${BARCODE}[bar];[0:v][bar]overlay=0:0,${TAGS_709}`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-bf",
        "2",
        "-g",
        "60",
        "-b:v",
        "12M",
        "-maxrate",
        "12M",
        "-bufsize",
        "24M",
        "-movflags",
        "+faststart",
        destination,
      ]);
      break;
    case "sync30.mp4":
      yield* generateSync(destination);
      break;
    case "tone.m4a":
      yield* generateTone(destination);
      break;
    case "badge.png":
      yield* generateBadge(destination);
      break;
  }
});
