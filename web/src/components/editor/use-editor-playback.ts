import { Option } from "effect";
import { useSyncExternalStore } from "react";

import { secondsAt, totalFrames, type LiveComposition } from "../../../../src/core/composition.ts";
import { mediaStamp } from "../../../../src/core/videoPreviewSchema.ts";
import type { ItemDetail, Media } from "../../api.ts";
import { playbackUrl } from "../../api/client.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import type { Player } from "../../lib/player.ts";
import { renderedName, shellRender } from "../../lib/render.ts";
import type { LiveRun } from "../../lib/run.ts";
import type { Target } from "../../lib/target.ts";
import { useVideoPreview } from "../../lib/video-preview.ts";
import { useComposition } from "./composition.tsx";
import { useVersionPreview } from "./history.tsx";
import { mediaUrl, shownMedia } from "./item-media.tsx";
import { useItemRender } from "./render-card.tsx";
import { aspectRatio } from "./stage.tsx";
import { useClipEditing } from "./use-clip-editing.ts";

export function useEditorPlayback(
  id: string,
  item: ItemDetail | undefined,
  player: Player,
  run: LiveRun,
  target: Target,
  reload: () => void,
) {
  const [mediaName, setMediaName] = useSessionField("media");
  const [mergeFilm] = useSessionField("mergeFilm");
  const versionView = useVersionPreview(item, player, setMediaName);
  const { preview } = versionView;
  const composition = useComposition(id, preview?.revision);
  const session = useEditorSession();
  const imported = useSyncExternalStore(session.subscribe, session.imported);
  const source = composition.data === null ? (imported ?? null) : composition.data;

  const merged =
    mergeFilm && (!mediaName || mediaName === mergeFilm.film.output) ? mergeFilm : undefined;

  const base =
    merged && item
      ? { ...merged, id, dir: item.dir, editing: true, published: false }
      : source &&
          item &&
          (!preview || preview.revision) &&
          (!mediaName || mediaName === source.film.output)
        ? { ...source, id, dir: item.dir }
        : undefined;

  const selected = item === undefined ? undefined : shownMedia(item, preview?.media ?? mediaName);

  // A render that finishes shows what it wrote and plays it from where the request pointed.
  const renderView = useItemRender(id, shellRender(run.steps, run.status === "running"), (done) => {
    if (done.revision) {
      composition.reload();
      reload();

      return;
    }

    if (done.first) reload();

    const written = Option.flatMap(Option.fromUndefinedOr(item), ({ dir }) =>
      renderedName(done, dir),
    );

    const at = target.start ?? 0;

    if (Option.isNone(written)) return;

    const name = written.value;

    // The render's end can reach the board before the file it rewrote does.
    if (!done.first && name === selected?.name && selected.mtime >= done.startedAt) {
      player.playFrom(at);
    } else {
      player.pause();
      setMediaName(name);
      player.seekOnLoad(at, true);
    }
  });

  function onFilm(saved: LiveComposition) {
    if (session.editing()) setMediaName(saved.film.output);
    composition.setData(saved);
    reload();
  }

  /**
   * Shows `doc` right away, keeping the held composition's publication state, and returns what was
   * held so a failed step can put it back.
   */
  function showComposition(doc: LiveComposition): LiveComposition | undefined {
    const held = composition.data ?? undefined;

    if (held === undefined) {
      composition.setData(doc);

      return undefined;
    }

    const { published, changes, sinceExport } = held;

    composition.setData(
      sinceExport === undefined
        ? { ...doc, published, changes }
        : { ...doc, published, changes, sinceExport },
    );

    return held;
  }

  const file =
    composition.data === null && !imported && !preview && selected?.kind === "video" && item
      ? { id, dir: item.dir, name: selected.name, stamp: mediaStamp(selected) }
      : undefined;

  const clips = useClipEditing(
    item,
    base,
    file,
    !!preview ||
      !!composition.error ||
      !!item?.running ||
      run.status === "running" ||
      !!imported ||
      !!merged,
    onFilm,
  );

  const live = clips.display;
  const output = live?.film.output ?? source?.film.output;
  const master = item?.media.find((m) => m.name === output);
  const rendered = live ? master : selected;

  const virtual: Media | undefined = output
    ? { kind: "video", name: output, mtime: 0, size: 0 }
    : undefined;

  const files =
    virtual && item
      ? [master ?? virtual, ...item.media.filter((m) => m.name !== output)]
      : (item?.media ?? []);

  const draft = (merged ? source : (live ?? source))?.published === false ? output : undefined;

  const media =
    source === undefined && !composition.error
      ? undefined
      : live
        ? (rendered ?? virtual)
        : renderView.render?.first && renderView.render.status === "running"
          ? undefined
          : selected;

  const video = media?.kind === "video";
  const videoSrc = !live && video && item ? playbackUrl(versionView.src(item, media)) : undefined;

  const scene = live?.film.scenes.length === 1 ? live.film.scenes[0] : undefined;

  const under =
    scene?.video &&
    !scene.clip &&
    (scene.video.offset ?? 0) === 0 &&
    !scene.video.phase &&
    (scene.video.speed ?? 1) === 1
      ? item?.media.find((m) => m.name === scene.video?.src)
      : undefined;

  const filePreview = useVideoPreview(
    id,
    live && !live.published ? under : media,
    player,
    videoSrc,
    preview !== undefined,
  );

  const playback = live
    ? {
        ...filePreview,
        footage: under && item && !live.published ? mediaUrl(item, under) : undefined,
        cached:
          live.published ||
          Math.abs(
            (filePreview.cached?.duration ?? 0) - secondsAt(live.film.fps, totalFrames(live.film)),
          ) < 0.05
            ? filePreview.cached
            : undefined,
        waiting: false,
        pending: filePreview.pending,
        fps: live.film.fps.num / live.film.fps.den,
        duration: secondsAt(live.film.fps, totalFrames(live.film)),
        ratio: live.film.width / live.film.height,
      }
    : filePreview;

  const ratio = (video ? playback.ratio : undefined) ?? aspectRatio(media?.aspect);

  const download =
    merged || preview || live || composition.error || source === undefined ? undefined : rendered;

  return {
    versionView,
    files,
    draft,
    film: source?.film,
    preview,
    merging: merged !== undefined,
    media,
    rendered,
    download,
    renderView,
    video,
    videoSrc,
    playback,
    ratio,
    setMediaName,
    live,
    clips,
    filmError: composition.error,
    onFilm,
    showComposition,
    reloadComposition: composition.reload,
  };
}
