import { sourceAt, type Scene, type Track, type Visual } from "./compositionScene.ts";
import type { ClipSpan, FrameCount } from "./compositionTime.ts";

export function clipSpan(scene: Scene, from = 0, until = scene.frames): ClipSpan {
  const source = scene.clip ?? { id: scene.id, from: 0, until: scene.frames };

  const at = (frame: number) =>
    frame === scene.frames
      ? source.until
      : source.from + (frame * (source.until - source.from)) / scene.frames;

  return { id: source.id, from: at(from), until: at(until) };
}

function advance(track: Track, frames: number): Track {
  if (frames === 0) return track;
  const position = sourceAt(track, frames);
  const offset = Math.floor(position + 1e-7);
  const phase = position - offset;
  const { phase: _, ...base } = track;

  return { ...base, offset, ...(phase > 1e-7 && { phase }) };
}

function sliceLayers(scene: Scene, from: number, until: number): Visual[] {
  return scene.layers.flatMap((layer): Visual[] => {
    const start = layer.from ?? 0;
    const end = layer.until ?? scene.frames;

    if (start >= until || end <= from) return [];
    const moving = layer.toX !== undefined || layer.toY !== undefined;
    const motion = layer.motion ?? { from: start, until: end };
    const linked = layer.kind === "text" && (start < from || end > until);

    return [
      {
        ...layer,
        from: Math.max(0, start - from),
        until: Math.min(until, end) - from,
        ...(moving && { motion: { from: motion.from - from, until: motion.until - from } }),
        ...(linked && { linked: true }),
      },
    ];
  });
}

export function sliceClip(scene: Scene, from: number, until: number, id: string): Scene {
  if (from === 0 && until === scene.frames) return scene.id === id ? scene : { ...scene, id };
  const { fadeIn, fadeOut, fadeInOffset, fadeOutOffset, video, audio, clipAudio, ...base } = scene;
  const left = (fadeInOffset ?? 0) + from;
  const right = (fadeOutOffset ?? 0) + scene.frames - until;

  return {
    ...base,
    id,
    frames: until - from,
    clip: clipSpan(scene, from, until),
    ...(video !== undefined && { video: advance(video, from) }),
    ...(audio !== undefined && { audio: advance(audio, from) }),
    ...(clipAudio !== undefined && { clipAudio: advance(clipAudio, from) }),
    ...(fadeIn !== undefined &&
      fadeIn > left && { fadeIn, ...(left > 0 && { fadeInOffset: left }) }),
    ...(fadeOut !== undefined &&
      fadeOut > right && { fadeOut, ...(right > 0 && { fadeOutOffset: right }) }),
    layers: sliceLayers(scene, from, until),
  };
}

export function retimeClip(scene: Scene, rate: number): Scene {
  const clip = clipSpan(scene);
  const frames: FrameCount = Math.max(1, Math.round((clip.until - clip.from) / rate));

  if (frames === scene.frames) return scene;
  const { video, audio, clipAudio, fadeIn, fadeOut, fadeInOffset, fadeOutOffset, ...base } = scene;
  const scale = frames / scene.frames;
  const at = (point: number) => Math.round(point * scale);
  const timed = (track: Track): Track => ({ ...track, speed: (track.speed ?? 1) / scale });
  const start = at(fadeIn ?? 0);
  const end = at(fadeOut ?? 0);
  const left = at(fadeInOffset ?? 0);
  const right = at(fadeOutOffset ?? 0);

  return {
    ...base,
    clip,
    frames,
    ...(video !== undefined && { video: timed(video) }),
    ...(audio !== undefined && { audio: timed(audio) }),
    ...(clipAudio !== undefined && { clipAudio: timed(clipAudio) }),
    ...(start > left && { fadeIn: start, ...(left > 0 && { fadeInOffset: left }) }),
    ...(end > right && { fadeOut: end, ...(right > 0 && { fadeOutOffset: right }) }),
    layers: scene.layers.map((layer) => {
      const from = Math.min(frames - 1, at(layer.from ?? 0));
      const until = Math.max(from + 1, at(layer.until ?? scene.frames));
      const path = layer.motion;

      return {
        ...layer,
        from,
        until,
        ...(path !== undefined && {
          motion: { from: Math.min(from, at(path.from)), until: Math.max(until, at(path.until)) },
        }),
      };
    }),
  };
}

// Compare the same pieces of a shot even when only one version has a cut at the edit boundary.
export function alignedClips(before: readonly Scene[], after: readonly Scene[]) {
  const boundaries = new Map<string, Set<number>>();

  for (const scene of [...before, ...after]) {
    if (scene.clip === undefined) continue;
    const clip = scene.clip;
    const points = boundaries.get(clip.id) ?? new Set<number>();
    points.add(clip.from);
    points.add(clip.until);
    boundaries.set(clip.id, points);
  }

  return (scenes: readonly Scene[]) => {
    if (boundaries.size === 0) return scenes;
    const seen = new Map<string, number>();

    return scenes.flatMap((scene) => {
      const clip = clipSpan(scene);
      const points = boundaries.get(clip.id);

      if (points === undefined) return [scene];
      const edges = new Set([0, scene.frames]);

      for (const point of points) {
        const frame = ((point - clip.from) * scene.frames) / (clip.until - clip.from);

        if (frame > 0 && frame < scene.frames && Math.abs(frame - Math.round(frame)) < 1e-7)
          edges.add(Math.round(frame));
      }

      const cuts = [...edges].toSorted((a, b) => a - b);

      return cuts.slice(1).map((until, i) => {
        const from = cuts[i]!;
        const at = clipSpan(scene, from, until).from;
        const key = clip.id + ":" + at.toFixed(7);
        const occurrence = (seen.get(key) ?? 0) + 1;
        seen.set(key, occurrence);

        return sliceClip(scene, from, until, occurrence === 1 ? key : `${key}#${occurrence}`);
      });
    });
  };
}
