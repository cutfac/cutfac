import { Option } from "effect";
import { RotateCcwIcon } from "lucide-react";
import { startTransition, useEffect, useMemo, useState } from "react";

import type { DroppedFile } from "@/components/ui/dropzone";

import type { LiveComposition } from "../../../../src/core/composition.ts";
import { itemNotFoundMessage } from "../../../../src/core/errors.ts";
import type { Feedback, ItemDetail, Media, MediaVersion } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { LiveFilm } from "../../lib/composition-clip.ts";
import { productionFor } from "../../lib/cut-lineage.ts";
import type { Player } from "../../lib/player.ts";
import { renderedName } from "../../lib/render.ts";
import type { Pin } from "../../lib/requests.ts";
import type { LiveRun } from "../../lib/run.ts";
import type { OutlineBox } from "../../lib/style-check-outline.ts";
import { NO_TARGET, withRange, withRegion, withoutRange, type Target } from "../../lib/target.ts";
import type { BoxAsk } from "./box-prompt.tsx";
import { CompositionBar } from "./composition.tsx";
import { CutCompare } from "./cut-compare.tsx";
import { Ago, useVersionNames } from "./history-preview.tsx";
import type { useVersionPreview } from "./history.tsx";
import { NoMedia } from "./item-media.tsx";
import { LayerOutlines } from "./layer-outlines.tsx";
import { PreviewBanner, useMergePreview } from "./preview-banner.tsx";
import { RenderFrame, type RenderView } from "./render-card.tsx";
import { SampleGuideCard, type SampleGuide } from "./sample-guide.tsx";
import { SceneStrip } from "./scene-strip.tsx";
import { Stage } from "./stage.tsx";
import { StoryStrip, type CompareCut } from "./story-strip.tsx";
import { Timeline } from "./timeline.tsx";
import { Transport } from "./transport.tsx";
import type { ClipEditing } from "./use-clip-editing.ts";
import type { useEditorPlayback } from "./use-editor-playback.ts";

interface EditorStageProps {
  item: ItemDetail;
  run: LiveRun;
  running: boolean;
  player: Player;
  live: LiveFilm | undefined;
  clips: ClipEditing;
  filmError: string | undefined;
  onFilm: (saved: LiveComposition) => void;
  playback: ReturnType<typeof useEditorPlayback>["playback"];
  media: Media | undefined;
  rendered: Media | undefined;
  ratio: number | undefined;
  video: boolean;
  videoSrc: string | undefined;
  versionView: ReturnType<typeof useVersionPreview>;
  restoreVersion: (version: MediaVersion) => Promise<boolean>;
  renderView: RenderView;
  guide: SampleGuide;
  pins: ReadonlyArray<Pin>;
  target: Target;
  ghost: Target | undefined;
  loop: boolean;
  setLoop: (loop: boolean) => void;
  point: (change: (current: Target) => Target) => void;
  clear: () => void;
  retarget: (next: Target) => void;
  setItem: (item: ItemDetail) => void;
  setMediaName: (name: string) => void;
  reload: () => void;
  editing: boolean;
  merging: boolean;
  focusComposer: () => void;
  ask: BoxAsk;
  onAttach: (files: ReadonlyArray<DroppedFile>) => void;
  onPin: (feedback: Feedback) => void;
}

/** The editing stage: player, storyboard strip, timeline and scene strip for the working film. */
export function EditorStage({
  item,
  run,
  running,
  player,
  live,
  clips,
  filmError,
  onFilm,
  playback,
  media,
  rendered,
  ratio,
  video,
  videoSrc,
  versionView,
  restoreVersion,
  renderView,
  guide,
  pins,
  target,
  ghost,
  loop,
  setLoop,
  point,
  clear,
  retarget,
  setItem,
  setMediaName,
  reload,
  editing,
  merging,
  focusComposer,
  ask,
  onAttach,
  onPin,
}: EditorStageProps) {
  const t = useMessages();
  const [compare, setCompare] = useState<{ cut: CompareCut; media: string | undefined }>();
  const [compareOutlines, setCompareOutlines] = useState<readonly OutlineBox[]>([]);
  const [restoring, setRestoring] = useState<string | undefined>(undefined);
  const preview = versionView.preview;
  const mediaName = media?.name;
  const nameOf = useVersionNames(item);
  const mergePreview = useMergePreview();
  const merge = merging ? mergePreview.view : undefined;

  const banner =
    preview !== undefined ? (
      <PreviewBanner
        previewing={t.preview.previewing}
        what={
          <>
            {nameOf(preview).full} · <Ago at={preview.at} />
          </>
        }
        apply={{
          label: t.history.restore,
          icon: <RotateCcwIcon data-icon="inline-start" />,
          pending: restoring === preview.id,
          disabled: running || restoring !== undefined,
          hint: running ? t.history.running : undefined,
          onClick: () => {
            if (restoring !== undefined) return;
            const id = preview.id;
            setRestoring(id);
            void versionView
              .restore((version) => restoreVersion(version))
              .finally(() => setRestoring((current) => (current === id ? undefined : current)));
          },
        }}
        cancel={{
          label: t.history.stopPreview,
          onClick: () => versionView.show(undefined),
        }}
      />
    ) : merge !== undefined ? (
      <PreviewBanner
        previewing={t.preview.previewing}
        what={t.versions.part.label(merge.label, merge.span)}
        apply={{
          label: t.versions.part.apply,
          pending: merge.busy,
          disabled: merge.busy,
          hint: merge.busy ? t.versions.part.busy : undefined,
          onClick: mergePreview.apply,
        }}
        cancel={{
          label: t.versions.part.cancel,
          disabled: merge.busy,
          hint: merge.busy ? t.versions.part.busy : undefined,
          onClick: mergePreview.cancel,
        }}
      />
    ) : undefined;

  const production = useMemo(() => {
    const film = live?.film;

    if (film === undefined) return undefined;

    return Option.getOrUndefined(productionFor(item.doc.feedback, item.history, film))?.feedback.id;
  }, [live?.film, item.doc.feedback, item.history]);

  useEffect(() => {
    if (
      compare !== undefined &&
      (compare.media !== mediaName || compare.cut.production !== production)
    )
      startTransition(() => setCompare(undefined));
  }, [compare, mediaName, production]);

  const comparing =
    compare !== undefined &&
    live?.film !== undefined &&
    compare.media === mediaName &&
    compare.cut.production === production &&
    compare.cut.shot.id !== undefined &&
    compare.cut.shot.frame !== undefined
      ? { cut: compare.cut, film: live.film, revision: live.revision }
      : undefined;

  const selectRange = (from: number, to?: number) =>
    point((current) => withRange(current, from, to, playback.fps));

  return (
    <>
      <CompositionBar
        doc={live}
        locked={merging || preview !== undefined}
        past={preview !== undefined}
        clips={clips}
        error={filmError === itemNotFoundMessage(item.id) ? undefined : filmError}
        onFilm={onFilm}
        player={player}
        onSelect={(from, to) => {
          point(() => withRange(NO_TARGET, from, to, playback.fps));
          setLoop(true);
          player.setLoop({ start: from, end: to });
          player.playFrom(from);
        }}
      />
      {media === undefined ? (
        <NoMedia
          item={item}
          run={run}
          view={renderView}
          onItem={setItem}
          onUploaded={setMediaName}
        />
      ) : (
        <>
          {banner === undefined ? <SampleGuideCard guide={guide} /> : banner}
          <div className="flex min-h-0 min-w-0 flex-1 gap-3">
            {comparing !== undefined ? (
              <div
                key={`compare-${comparing.cut.production}-${comparing.cut.shot.id}`}
                className="flex min-h-0 min-w-0 flex-1 flex-col"
              >
                <CutCompare
                  item={item}
                  player={player}
                  film={comparing.film}
                  revision={comparing.revision}
                  production={comparing.cut.production}
                  number={comparing.cut.number}
                  shot={comparing.cut.shot}
                  onClose={() => setCompare(undefined)}
                  onVideoOutlines={setCompareOutlines}
                />
              </div>
            ) : null}
            <div key="stage-frame" className="flex min-h-0 min-w-0 flex-1 flex-col">
              <RenderFrame
                view={renderView}
                ratio={ratio ?? 9 / 16}
                previous={
                  !live &&
                  renderView.render?.status === "running" &&
                  Option.contains(renderedName(renderView.render, item.dir), media.name)
                }
              >
                <Stage
                  clips={clips}
                  media={media}
                  live={live}
                  player={player}
                  src={videoSrc ?? versionView.src(item, media)}
                  poster={playback.cached?.poster}
                  kind={media.kind}
                  ratio={ratio}
                  region={preview === undefined ? target.region : undefined}
                  ghost={preview === undefined ? ghost?.region : undefined}
                  onRegion={(region) => point((current) => withRegion(current, region))}
                  ask={ask}
                  onAttach={onAttach}
                  pins={pins}
                  onPin={onPin}
                  drawable={preview === undefined}
                  merging={merging}
                  overlay={
                    comparing !== undefined ? <LayerOutlines boxes={compareOutlines} /> : undefined
                  }
                />
              </RenderFrame>
            </div>
          </div>
          {video ? (
            <>
              <StoryStrip
                item={item}
                live={live}
                filmError={filmError}
                player={player}
                target={target}
                retarget={retarget}
                setItem={setItem}
                editing={editing}
                merging={merging}
                previewing={preview !== undefined}
                onCompare={(cut) => {
                  if (cut.shot.frame === undefined) return;

                  setCompareOutlines([]);
                  setCompare({ cut, media: mediaName });
                }}
              />
              <Timeline
                live={live}
                player={player}
                src={versionView.src(item, media)}
                playback={playback}
                target={clips.target}
                ghost={ghost}
                onRange={selectRange}
                onMarked={() => {
                  if (!editing) focusComposer();
                }}
                onUnmarked={() => point(withoutRange)}
                pins={pins}
              />
              <Transport
                fps={playback.fps}
                onRange={selectRange}
                duration={playback.duration}
                player={player}
                target={clips.target}
                loop={loop}
                onLoop={setLoop}
              />
            </>
          ) : (
            <p className="text-center text-xs text-muted-foreground">{t.item.imageHint}</p>
          )}
        </>
      )}
      {item.sequence !== undefined && preview === undefined ? (
        <SceneStrip
          key={item.sequence.batch}
          item={item}
          track={item.sequence}
          media={rendered}
          target={target}
          onRefresh={(name) => {
            player.pause();
            clear();
            setMediaName(name);
            player.seek(0);
            reload();
          }}
        />
      ) : null}
    </>
  );
}
