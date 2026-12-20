import { ClapperboardIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { usePointerDrag } from "@/components/item-pointer-provider";

import { LiveComposition } from "../../../src/core/composition.ts";
import { fileUrl, type ItemPointer, type ItemSummary } from "../api.ts";
import { q, request } from "../api/client.ts";
import { desktop } from "../desktop.ts";
import { href } from "../hooks.ts";
import { CompositionPreview } from "../lib/composition-preview.ts";
import { Player } from "../lib/player.ts";

/** Where a video shows from while it isn't playing. */
export const POSTER_TIME = 0.1;

/**
 * The card's picture: its first video, else its first image. On the board, dragging it moves the
 * card like the rest of it; in the desktop app, an ⌥-drag takes the file out of the app instead, to drop a copy
 * in Finder or another app.
 */
export function Thumbnail({
  item,
  pointer,
  overlay = false,
  large = false,
}: {
  item: ItemSummary;
  pointer?: ItemPointer;
  overlay?: boolean;
  /** As wide as its place, as in the gallery, rather than a card's small one. */
  large?: boolean;
}) {
  const [preview, setPreview] = useState<{ key: string; doc: LiveComposition }>();
  const drag = usePointerDrag();
  const exportFile = useRef(false);
  const card = useRef<HTMLDivElement>(null);
  const key = item.id + ":" + item.updatedAt;
  const { id, hasComposition } = item;

  useEffect(() => {
    if (!hasComposition || !card.current) return;
    const controller = new AbortController();
    const { signal } = controller;

    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      void request(LiveComposition, "/api/item/composition" + q(id), { signal }).then(
        (doc) => {
          if (!signal.aborted) setPreview({ key, doc });
        },
        () => {},
      );
    });

    observer.observe(card.current);

    return () => {
      controller.abort();
      observer.disconnect();
    };
  }, [key, id, hasComposition]);

  const doc = preview?.key === key ? preview.doc : undefined;

  const media = hasComposition
    ? doc?.published
      ? item.media.find((m) => m.name === doc.film.output)
      : undefined
    : (item.media.find((m) => m.kind === "video") ?? item.media.find((m) => m.kind === "image"));

  const box = large
    ? "aspect-9/16 w-full overflow-hidden rounded-2xl bg-muted"
    : "aspect-9/16 w-16 shrink-0 overflow-hidden rounded-2xl bg-muted";

  const path = media && `${item.dir}/${media.name}`;

  const picture =
    !media || !path ? (
      hasComposition && doc ? (
        <DraftPoster key={doc.revision} doc={doc} item={item} box={box} />
      ) : (
        <div ref={card} className={`${box} flex items-center justify-center text-muted-foreground`}>
          <ClapperboardIcon className={large ? "size-8" : "size-5"} />
        </div>
      )
    ) : media.kind === "video" ? (
      <video
        className={`${box} block object-cover`}
        // The fragment makes browsers paint a frame instead of a blank box.
        src={`${fileUrl(path, media.mtime)}#t=${POSTER_TIME}`}
        muted
        playsInline
        preload="metadata"
      />
    ) : (
      <img
        className={`${box} block object-cover`}
        src={fileUrl(path, media.mtime)}
        alt=""
        loading="lazy"
      />
    );

  if ((!pointer && !(desktop && path)) || overlay) return picture;

  return (
    // Above the card's link, so an ⌥-drag here can take the file. The card's link is the one to
    // focus and read out.
    <a
      href={href("item", item.id)}
      tabIndex={-1}
      aria-hidden
      draggable={!!pointer}
      className="relative z-10 block shrink-0"
      onPointerDown={(event) => {
        exportFile.current = !!desktop && !!path && event.altKey;
        event.currentTarget.draggable = !!pointer || exportFile.current;

        if (exportFile.current) event.stopPropagation();
      }}
      onDragStart={(event) => {
        if (pointer && !exportFile.current) return drag(event, pointer);

        // The page's own drag gives way to one that carries the file.
        event.preventDefault();

        if (path) desktop?.startDrag(path);
      }}
    >
      {picture}
    </a>
  );
}

function DraftPoster({ doc, item, box }: { doc: LiveComposition; item: ItemSummary; box: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { id, dir } = item;
  useEffect(() => {
    if (!canvas.current) return;
    const player = new Player();
    player.seekOnLoad(POSTER_TIME);
    let engine: CompositionPreview | undefined;

    function release() {
      engine?.dispose();
      engine = undefined;
    }

    const done = () => queueMicrotask(release);
    engine = new CompositionPreview(canvas.current, player, done, 3 * 1024 * 1024, undefined, done);
    engine.update({ ...doc, id, dir });

    return release;
  }, [doc, id, dir]);

  return <canvas ref={canvas} className={`${box} block object-cover`} aria-hidden />;
}
