import { useEffect, useMemo, useState } from "react";

import type { VideoPreview } from "../../../src/core/videoPreviewSchema.ts";
import { api, type Media, type PreviewKey } from "../api.ts";
import type { SaveStrip } from "./filmstrip.ts";
import { type Player, usePlayer, useWaitingForFrame } from "./player.ts";

const ASSUMED_FPS = 30;

export interface Preview {
  readonly footage?: string | undefined;
  readonly fps: number;
  readonly waiting: boolean;
  readonly cached: VideoPreview | undefined;
  readonly save: SaveStrip | undefined;
  readonly pending: boolean;
}

// Frame stepping and saving the completed strip share a single ffprobe, whichever finishes first.
function videoSource(key: PreviewKey) {
  let rate: Promise<number | undefined> | undefined;

  function probe() {
    rate ??= api.frameRate(key.id, key.file).then(
      ({ fps }) => (fps > 0 ? fps : undefined),
      () => undefined,
    );

    return rate;
  }

  function save(preview: VideoPreview) {
    void probe()
      .then((fps) => api.savePreview(key, fps ? { ...preview, fps } : preview))
      .catch(() => undefined);
  }

  return { key, probe, save };
}

type Source = ReturnType<typeof videoSource>;

export function useVideoPreview(
  id: string,
  media: Media | undefined,
  player: Player,
  src: string | undefined,
  historical: boolean,
) {
  const waiting = useWaitingForFrame(player, src);
  const duration = usePlayer(player, (state) => state.duration);
  const ratio = usePlayer(player, (state) => state.ratio);
  const file = media?.kind === "video" ? media.name : undefined;
  const size = media?.size;
  const mtime = media?.mtime;

  const source = useMemo(
    () =>
      file !== undefined && size !== undefined && mtime !== undefined
        ? videoSource({ id, file, size, mtime })
        : undefined,
    [id, file, size, mtime],
  );

  const [read, setRead] = useState<{ source: Source; cached: VideoPreview | null }>();
  const [measured, setMeasured] = useState<{ source: Source; fps: number }>();
  const cached = historical ? null : read?.source === source ? read?.cached : undefined;

  useEffect(() => {
    if (!source || historical) return;

    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(2500)]);

    void api
      .preview(source.key, signal)
      .catch(() => null)
      .then((result) => {
        if (!abort.signal.aborted) setRead({ source, cached: result });
      });

    return () => abort.abort();
  }, [source, historical]);

  useEffect(() => {
    if (!source || cached === undefined || cached?.fps || waiting) return;

    let active = true;

    void source.probe().then((fps) => {
      if (!active || !fps) return;

      if (cached) source.save(cached);
      setMeasured({ source, fps });
    });

    return () => {
      active = false;
    };
  }, [source, cached, waiting]);

  const fps = measured?.source === source ? measured?.fps : undefined;

  return {
    waiting,
    pending: source !== undefined && cached === undefined,
    cached: cached ?? undefined,
    save: historical ? undefined : source?.save,
    fps: cached?.fps ?? fps ?? ASSUMED_FPS,
    duration: duration || cached?.duration || 0,
    ratio: ratio ?? (cached ? cached.width / cached.height : undefined),
  };
}
