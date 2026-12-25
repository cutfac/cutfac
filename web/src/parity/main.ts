import "./enable-timing.ts";
import { Option, Schema } from "effect";

import {
  layerBounds,
  placement,
  secondsAt,
  timeline,
  type Composition,
  LiveComposition,
} from "../../../src/core/composition.ts";
import { q, request } from "../api/client.ts";
import { itemApi } from "../api/items.ts";
import { CompositionPreview, type LiveFilm } from "../lib/composition-preview.ts";
import { Player } from "../lib/player.ts";
import {
  beginVideoCallbacks,
  endVideoCallbacks,
  installMediaTracking,
  startAudioCapture,
  stopAudioCapture,
  type VideoCallback,
} from "./audio-capture.ts";
import {
  createPlaybackSampler,
  type BarcodeSpec,
  type CanvasSample,
  type OverlaySpec,
  type PointSpec,
  type SamplerGeometry,
} from "./sampler.ts";

export interface ParityFrame {
  readonly png: string;
  readonly kind: string;
  readonly ms: number;
}

export interface PlaybackSample extends CanvasSample {
  readonly clock: number;
}

export interface ParityPlayResult {
  readonly samples: ReadonlyArray<PlaybackSample>;
  readonly callbacks: ReadonlyArray<VideoCallback>;
  readonly wavBase64: string;
  readonly audioStart: number;
  readonly rafHz: number;
}

export interface GeometryOverride {
  readonly barcode?: BarcodeSpec;
  readonly overlay?: OverlaySpec;
  readonly flash?: PointSpec;
  readonly redFlash?: ReadonlyArray<PointSpec>;
}

export interface PlaySpec {
  readonly muted?: boolean;
  readonly geometry?: GeometryOverride;
}

interface Loaded {
  readonly itemId: string;
  readonly doc: LiveFilm;
  readonly player: Player;
  readonly preview: CompositionPreview;
}

const FilmResponse = Schema.NullOr(LiveComposition);

const MeasureDetail = Schema.Struct({ kind: Schema.String });

const canvas = document.getElementById("stage");

if (!(canvas instanceof HTMLCanvasElement)) throw new Error("Missing #stage canvas");

const stage = canvas;

installMediaTracking();

let current: Loaded | undefined;

let activeCancel: (() => void) | undefined;

let assetFailed = false;

function disposeCurrent(): void {
  if (current === undefined) return;
  current.preview.dispose();
  current.player.pause();
  current = undefined;
}

async function load(itemId: string): Promise<void> {
  if (current?.itemId === itemId) return;
  stop();
  disposeCurrent();

  const [item, doc] = await Promise.all([
    itemApi.item(itemId),
    request(FilmResponse, "/api/item/composition" + q(itemId)),
  ]);

  if (doc === null) throw new Error(`Item ${itemId} has no composition`);

  stage.style.width = `${doc.film.width}px`;
  stage.style.height = `${doc.film.height}px`;

  const player = new Player();

  assetFailed = false;

  const preview = new CompositionPreview(stage, player, (failed) => {
    assetFailed = failed;
  });

  const film: LiveFilm = { ...doc, id: item.id, dir: item.dir };

  current = { itemId, doc: film, player, preview };
  preview.update(film);
}

function geometryFor(film: Composition, override?: GeometryOverride): SamplerGeometry {
  const width = film.width;
  const height = film.height;
  let overlay = override?.overlay;
  let flash: PointSpec = override?.flash ?? { x: width / 2, y: height / 2 };
  const probes: PointSpec[] = override?.redFlash === undefined ? [] : [...override.redFlash];
  const seen = new Set(probes.map((probe) => `${probe.x}:${probe.y}`));

  for (const shot of timeline(film)) {
    for (const layer of shot.scene.layers) {
      if (layer.kind !== "box") continue;
      const color = layer.color.toLowerCase();
      const span = placement(layer, shot.scene.frames);

      if (color === "#0000ff" && overlay === undefined) {
        const first = layerBounds(layer, span, 0, width);
        const second = layerBounds(layer, span, 1, width);
        const stepX = second.x - first.x;

        if (stepX !== 0)
          overlay = { y: layer.y, originX: first.x, stepX, offset: shot.from, threshold: 160 };
      } else if (color === "#ff0000") {
        const bounds = layerBounds(layer, span, span.origin, width);
        const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
        const key = `${point.x}:${point.y}`;

        if (!seen.has(key)) {
          seen.add(key);
          probes.push(point);
        }

        if (
          override?.flash === undefined &&
          Math.abs(width / 2 - point.x) <= bounds.width / 2 + 1 &&
          Math.abs(height / 2 - point.y) <= bounds.height / 2 + 1
        )
          flash = { x: width / 2, y: height / 4 };
      }
    }
  }

  const base: SamplerGeometry = {
    width,
    height,
    barcode: override?.barcode ?? { y: 32, columns: 12, threshold: 128 },
    flash,
  };

  if (overlay !== undefined && probes.length > 0) return { ...base, overlay, redFlash: probes };

  if (overlay !== undefined) return { ...base, overlay };

  if (probes.length > 0) return { ...base, redFlash: probes };

  return base;
}

function waitForFrame(loaded: Loaded, index: number): Promise<{ kind: string; ms: number }> {
  const { player, doc } = loaded;
  const { fps } = doc.film;
  const total = doc.film.scenes.reduce((sum, scene) => sum + scene.frames, 0);

  if (!Number.isInteger(index) || index < 0 || index >= total)
    return Promise.reject(new Error(`Frame ${index} is outside 0..${total - 1}`));

  const time = secondsAt(fps, index);
  const frameDuration = fps.den / fps.num;
  const state = player.getState();

  if (Math.abs(state.time - time) < 1e-9) {
    const away =
      time > 0 ? 0 : Math.min(frameDuration, state.duration > 0 ? state.duration : frameDuration);

    player.seek(away);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let startedAt = 0;
    let timer = 0;
    let observer: PerformanceObserver | undefined;

    const complete = (result: { kind: string; ms: number } | undefined, error?: Error) => {
      if (settled) return;
      settled = true;

      if (timer !== 0) window.clearTimeout(timer);
      observer?.disconnect();

      if (result !== undefined) resolve(result);
      else reject(error ?? new Error("Frame did not paint"));
    };

    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (settled || entry.name !== "cutfac:seek:exact") continue;

        if (entry.startTime < startedAt - 0.5) continue;

        // SAFETY: Chromium exposes the performance.measure detail on measure entries.
        const measure = entry as PerformanceEntry & {
          readonly detail?: { readonly kind?: string };
        };

        const decoded = Schema.decodeUnknownOption(MeasureDetail)(measure.detail);

        const kind = Option.getOrElse(
          Option.map(decoded, (value) => value.kind),
          () => "exact",
        );

        complete({ kind, ms: entry.duration });
      }
    });
    observer.observe({ entryTypes: ["measure"] });
    timer = window.setTimeout(() => {
      const suffix = assetFailed ? " (an asset failed to load)" : "";

      complete(undefined, new Error(`Frame ${index} did not paint within 8s${suffix}`));
    }, 8000);
    startedAt = performance.now();
    player.seek(time);
  });
}

function stop(): void {
  activeCancel?.();
  current?.player.pause();
}

async function frame(n: number): Promise<ParityFrame> {
  const loaded = current;

  if (loaded === undefined) throw new Error("No composition loaded");

  stop();
  loaded.player.pause();

  const measured = await waitForFrame(loaded, n);

  return { png: stage.toDataURL("image/png"), kind: measured.kind, ms: measured.ms };
}

async function play(seconds: number, spec?: PlaySpec): Promise<ParityPlayResult> {
  const loaded = current;

  if (loaded === undefined) throw new Error("No composition loaded");

  stop();
  const { player, doc } = loaded;

  player.pause();
  await waitForFrame(loaded, 0);

  const muted = spec?.muted === true;

  if (player.getState().muted !== muted) player.toggleMute();

  const geometry = geometryFor(doc.film, spec?.geometry);
  const sampler = createPlaybackSampler(stage, geometry, Math.ceil(seconds * 240) + 64);

  await startAudioCapture();
  beginVideoCallbacks();

  return new Promise<ParityPlayResult>((resolve, reject) => {
    let frameId = 0;
    let count = 0;
    let finished = false;
    let firstStamp: number | undefined;

    const finish = (failure?: Error) => {
      if (finished) return;
      finished = true;
      activeCancel = undefined;
      cancelAnimationFrame(frameId);
      player.pause();
      void stopAudioCapture().then(
        (audio) => {
          const callbacks = endVideoCallbacks();

          if (failure !== undefined) {
            reject(failure);

            return;
          }

          let samples: PlaybackSample[];

          try {
            samples = sampler.read();
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));

            return;
          }

          const first = samples[0];
          const last = samples.at(-1);

          const rafHz =
            first !== undefined && last !== undefined && last.t > first.t
              ? ((samples.length - 1) * 1000) / (last.t - first.t)
              : 0;

          resolve({
            samples,
            callbacks,
            wavBase64: audio.wavBase64,
            audioStart: audio.audioStart,
            rafHz,
          });
        },
        (error: Error) => {
          endVideoCallbacks();
          reject(error);
        },
      );
    };

    const tick = (t: number) => {
      if (finished) return;

      try {
        sampler.capture(t, player.getState().time);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));

        return;
      }

      count++;
      firstStamp ??= t;

      if (count > 1 && (player.getState().paused || (t - firstStamp) / 1000 >= seconds)) {
        finish();

        return;
      }

      frameId = requestAnimationFrame(tick);
    };

    activeCancel = () => finish();
    player.play();
    frameId = requestAnimationFrame(tick);
  });
}

function rasterizer(): string {
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2") ?? probe.getContext("webgl");

    if (gl === null) return "none";

    const extension = gl.getExtension("WEBGL_debug_renderer_info");

    const renderer: unknown =
      extension !== null
        ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER);

    const text = String(renderer ?? "").trim();

    gl.getExtension("WEBGL_lose_context")?.loseContext();

    if (extension === null) return text === "" ? "unknown" : `${text} (renderer hidden)`;

    return text === "" ? "unknown" : text;
  } catch {
    return "unknown";
  }
}

declare global {
  interface Window {
    cutfacParity: {
      load(itemId: string): Promise<void>;
      frame(n: number): Promise<ParityFrame>;
      play(seconds: number, spec?: PlaySpec): Promise<ParityPlayResult>;
      stop(): void;
      rasterizer(): string;
    };
  }
}

window.cutfacParity = { load, frame, play, stop, rasterizer };
