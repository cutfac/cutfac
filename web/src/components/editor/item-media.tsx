import { Option } from "effect";
import { LayersIcon, PlusIcon } from "lucide-react";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { StackMark } from "@/components/stack-mark";
import { Button } from "@/components/ui/button";
import { Dropzone, type DroppedFile } from "@/components/ui/dropzone";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";

import { api, fileUrl, type ItemDetail, type Media } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { sourceUrl, type LiveFilm } from "../../lib/composition-clip.ts";
import { writeItem } from "../../lib/item-store.ts";
import { sendFailed } from "../../lib/notify.ts";
import { previewBusy, subscribePreviewBusy } from "../../lib/preview-priority.ts";
import type { LiveRun } from "../../lib/run.ts";
import { FileStrip } from "./attachments.tsx";
import { FirstCut } from "./first-cut.tsx";
import { MediaThumbnail } from "./media-thumbnail.tsx";
import { RenderCard, type RenderView } from "./render-card.tsx";

/** The media to show: the chosen one, else the first video, else whatever there is. */
export function shownMedia(item: ItemDetail, name: string | undefined): Media | undefined {
  return (
    item.media.find((media) => media.name === name) ??
    item.media.find((media) => media.kind === "video") ??
    item.media[0]
  );
}

export const mediaUrl = (item: ItemDetail, media: Media) =>
  `${fileUrl(`${item.dir}/${media.name}`, media.mtime)}&size=${media.size}`;

export function compositionMediaUrl(item: ItemDetail, media: Media, live?: LiveFilm): string {
  const stamp = live?.assets[media.name];

  return live && stamp && stamp !== "missing" ? sourceUrl(live, media.name) : mediaUrl(item, media);
}

/** Upload a file as new media of the item; the server names it with its aspect. */
function useUpload(item: ItemDetail, onUploaded: (name: string) => void) {
  const [uploading, setUploading] = useState(false);

  function upload(file: File | undefined) {
    if (file === undefined || uploading) return;

    setUploading(true);

    writeItem(item.id, {
      owns: ["files"],
      send: () => api.uploadMedia(item.id, file, { owner: item.doc.created ?? "" }),
    })
      .then((next) => {
        if (!next) return;

        const added = next.media.find(
          (media) => !item.media.some((old) => old.name === media.name),
        );

        if (added !== undefined) onUploaded(added.name);
      }, sendFailed)
      .finally(() => setUploading(false));
  }

  return {
    uploading,
    /** Takes the first of the files dropped or picked. */
    fromFiles: (files: ReadonlyArray<DroppedFile>) => upload(files[0]?.file),
  };
}

const MEDIA_ACCEPT = "video/*,image/*";

/**
 * The stage before the item has media: while an agent makes the first version, that it is at work;
 * otherwise, a place to drop footage to start from.
 */
export function NoMedia({
  item,
  run,
  view,
  onUploaded,
}: {
  item: ItemDetail;
  run: LiveRun;
  view: RenderView;
  onUploaded: (name: string) => void;
}) {
  const { uploading, fromFiles } = useUpload(item, onUploaded);

  const making =
    item.running ||
    run.status === "running" ||
    view.render?.status === "running" ||
    (view.render?.first && view.render.status === "done") ||
    Option.isSome(view.shell);

  return (
    <>
      <EmptyStage uploading={uploading} onFiles={fromFiles}>
        {making ? (
          <FirstCut key={run.subject ?? item.id} item={item} run={run} view={view} />
        ) : null}
      </EmptyStage>
      {view.render?.status === "failed" || view.render?.status === "stopped" ? (
        <RenderCard view={view} compact fixing={making} />
      ) : null}
    </>
  );
}

/** The empty stage, which takes the first video or picture dropped or picked. */
export function EmptyStage({
  children,
  uploading,
  onFiles,
}: {
  children?: ReactNode;
  uploading: boolean;
  onFiles: (files: ReadonlyArray<DroppedFile>) => void;
}) {
  const openFiles = useRef<() => void>(null);
  const t = useMessages();

  return (
    <Dropzone
      label={t.attachments.drop.media}
      accept={MEDIA_ACCEPT}
      multiple={false}
      openRef={openFiles}
      onFiles={onFiles}
      className="flex min-h-0 min-w-0 flex-1"
    >
      {children ?? (
        <div className="flex flex-1 rounded-3xl border border-dashed">
          <Empty>
            <EmptyHeader>
              <EmptyMedia>
                <StackMark />
              </EmptyMedia>
              <EmptyTitle>{t.item.noMediaTitle}</EmptyTitle>
              <EmptyDescription>{t.item.noMediaBody}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" onClick={() => openFiles.current?.()}>
                {uploading ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <PlusIcon data-icon="inline-start" />
                )}
                {t.item.addMedia}
              </Button>
            </EmptyContent>
          </Empty>
        </div>
      )}
    </Dropzone>
  );
}

const noopSubscribe = () => () => {};

const notBusy = () => false;

/** Every file of the item; pick one to edit, or add another. */
export function MediaStrip({
  item,
  live,
  files,
  draft,
  shown,
  waiting,
  poster,
  onPick,
  onUploaded,
}: {
  item: ItemDetail;
  live?: LiveFilm | undefined;
  shown: Media;
  files: readonly Media[];
  draft: string | undefined;
  waiting: boolean;
  poster: string | undefined;
  onPick: (name: string) => void;
  onUploaded: (name: string) => void;
}) {
  const { uploading, fromFiles } = useUpload(item, onUploaded);
  const t = useMessages();

  const stageBusy = useSyncExternalStore(
    live ? subscribePreviewBusy : noopSubscribe,
    live ? previewBusy : notBusy,
  );

  return (
    <FileStrip
      title={t.attachments.media}
      label={t.attachments.drop.media}
      addLabel={t.item.addMedia}
      accept={MEDIA_ACCEPT}
      multiple={false}
      uploading={uploading}
      onFiles={fromFiles}
    >
      {files.map((media) => (
        <button
          key={media.name}
          type="button"
          aria-pressed={media.name === shown.name}
          title={media.name}
          className="group/media flex w-20 shrink-0 flex-col gap-1 rounded-2xl p-1 text-left outline-none select-none hover:bg-muted focus-visible:bg-muted"
          onClick={() => onPick(media.name)}
        >
          {draft === media.name ? (
            <span className="grid aspect-square w-full place-items-center rounded-2xl bg-muted text-muted-foreground group-aria-pressed/media:ring-2 group-aria-pressed/media:ring-selection">
              <LayersIcon className="size-5" />
            </span>
          ) : (
            <MediaThumbnail
              src={compositionMediaUrl(item, media, live)}
              media={media}
              waiting={waiting || stageBusy}
              poster={media.name === shown.name ? poster : undefined}
            />
          )}
          <span className="truncate text-xs text-muted-foreground group-aria-pressed/media:font-medium group-aria-pressed/media:text-foreground">
            {media.name === draft ? t.render.draftCut : media.name}
          </span>
        </button>
      ))}
    </FileStrip>
  );
}
