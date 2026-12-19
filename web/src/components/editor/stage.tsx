import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

import { Dropzone, type DroppedFile } from "@/components/ui/dropzone";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import type { Feedback, Region, Media } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { MIN_BOX, boxBetween, editBox, isHandle, type Handle, type Point } from "../../lib/box.ts";
import {
  captionsAt,
  editCaption,
  matchesCaptionBase,
  withCaption,
} from "../../lib/caption-edit.ts";
import type { LiveFilm } from "../../lib/composition-preview.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { usePlayer, useWaitingForFrame, type Player } from "../../lib/player.ts";
import type { Pin } from "../../lib/requests.ts";
import { clampUnit } from "../../lib/target.ts";
import { BoxPrompt, type BoxAsk } from "./box-prompt.tsx";
import { CaptionDrag } from "./caption-editor.tsx";
import { LayerHandles, hitGraphic } from "./clip-layers.tsx";
import { CompositionCanvas } from "./composition.tsx";
import { SourceVideo } from "./source-video.tsx";
import { PinMark, AreaMark, RegionBox } from "./stage-marks.tsx";
import type { ClipEditing } from "./use-clip-editing.ts";

type Drag =
  | {
      readonly kind: "draw";
      readonly from: Point;
      readonly to: Point;
      /** Past the wobble threshold: a box is being drawn, not a click. */
      readonly drawing: boolean;
    }
  | {
      readonly kind: "edit";
      readonly handle: Handle;
      readonly from: Point;
      readonly to: Point;
      readonly box: Region;
      /** The request box was open for it, so it stays with the edited box. */
      readonly reopen: boolean;
    };

const edited = (drag: Extract<Drag, { kind: "edit" }>): Region => ({
  ...editBox(drag.box, drag.handle, drag.to.x - drag.from.x, drag.to.y - drag.from.y),
  at: drag.box.at,
});

/** Where the pointer is on the element, as fractions of its size. */
function pointOn(event: PointerEvent<HTMLElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect();

  return {
    x: clampUnit((event.clientX - rect.left) / rect.width),
    y: clampUnit((event.clientY - rect.top) / rect.height),
  };
}

/** `[9x16]` → 0.5625; the frame's graphic before the video itself says. */
export function aspectRatio(aspect: string | undefined): number | undefined {
  const match = /(\d+)x(\d+)/.exec(aspect ?? "");

  if (match === null) return undefined;

  const width = Number(match[1]);
  const height = Number(match[2]);

  return width > 0 && height > 0 ? width / height : undefined;
}

interface StageProps {
  clips: ClipEditing;
  live?: LiveFilm | undefined;
  player: Player;
  src: string;
  poster: string | undefined;
  media: Media;
  kind: "video" | "image";
  /** Width over height to lay the frame out with until the file reports its own. */
  ratio: number | undefined;
  region: Region | undefined;
  /** A past request's box, outlined so the user sees what it pointed at. */
  ghost: Region | undefined;
  onRegion: (region: Region | undefined) => void;
  /** Where a request about a freshly drawn box goes, asked right beside the box. */
  ask: BoxAsk;
  /** Files dropped on the frame with no box drawn, which go with the chat's next request. */
  onAttach: (files: ReadonlyArray<DroppedFile>) => void;
  /** The requests on this media still in play; the ones about a box are numbered on it. */
  pins: ReadonlyArray<Pin>;
  onPin: (feedback: Feedback) => void;
  /** A box can be drawn; off while the frame shows something other than the file. */
  drawable: boolean;
  /** A merge preview is showing; caption edits wait until it ends. */
  merging: boolean;
  /** Marks drawn over the frame, such as a style-check layer outline. */
  overlay?: ReactNode;
}

/**
 * The frame being edited. Click plays and pauses; dragging across it marks a box on the current
 * frame, which is how the user points at something in the picture, and opens a small request box
 * beside it. The box moves by its inside and resizes by its edges and corners. Requests still in
 * play keep a numbered pin on their box.
 */
export function Stage({
  clips,
  live,
  player,
  src,
  poster,
  media,
  kind,
  ratio,
  region,
  ghost,
  onRegion,
  ask,
  onAttach,
  pins,
  onPin,
  drawable,
  merging,
  overlay,
}: StageProps) {
  const firstClick = useRef(0);
  const pendingPlay = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(pendingPlay.current), []);
  const session = useEditorSession();
  const [preview, setPreview] = useState<LiveFilm>();
  const [editing] = useSessionField("caption");
  const [target] = useSessionField("target");

  const edit =
    drawable && live && editing && matchesCaptionBase(editing, live) ? editing : undefined;

  const [drag, setDrag] = useState<Drag | undefined>(undefined);
  const [imageRatio, setImageRatio] = useState<number | undefined>(undefined);

  /** The box the request box was opened for; it stays open only while that box is the one set. */
  const [asking, setAsking] = useState<Region | undefined>(() =>
    session.boxDraft ? region : undefined,
  );

  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);

  const videoRatio = usePlayer(player, (state) => state.ratio);
  const waiting = useWaitingForFrame(player, !live && kind === "video" ? src : undefined);
  const frameRatio = (kind === "video" ? videoRatio : imageRatio) ?? ratio ?? 9 / 16;
  const t = useMessages();

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const grabbed = event.target instanceof Element ? event.target : undefined;

    // The box's own buttons and the pins take their clicks themselves.
    if (event.button !== 0 || grabbed?.closest("button") != null) return;

    clips.pick(undefined);
    setPreview(undefined);
    window.clearTimeout(pendingPlay.current);
    event.currentTarget.setPointerCapture(event.pointerId);
    const at = pointOn(event);
    const handle = grabbed?.closest<HTMLElement>("[data-handle]")?.dataset.handle;

    setDrag(
      region !== undefined && isHandle(handle)
        ? { kind: "edit", handle, from: at, to: at, box: region, reopen: asking === region }
        : { kind: "draw", from: at, to: at, drawing: false },
    );
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (drag === undefined) return;

    const to = pointOn(event);

    if (drag.kind === "edit") {
      setDrag({ ...drag, to });

      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();

    const moved = Math.hypot((to.x - drag.from.x) * rect.width, (to.y - drag.from.y) * rect.height);

    const drawing = drawable && (drag.drawing || moved > 4);

    if (drawing && !drag.drawing) player.pause();

    setDrag({ kind: "draw", from: drag.from, to, drawing });
  }

  function titleAt(y: number, time: number) {
    if (!live || edit || !drawable || region) return;
    const pixel = y * live.film.height;

    return captionsAt(live.film, time).find(
      ({ bounds }) => pixel >= bounds.y && pixel < bounds.y + bounds.height,
    );
  }

  function onPointerUp() {
    if (drag === undefined) return;

    setDrag(undefined);

    if (drag.kind === "edit") {
      const next = edited(drag);

      const same =
        next.x === drag.box.x &&
        next.y === drag.box.y &&
        next.w === drag.box.w &&
        next.h === drag.box.h;

      if (!same) onRegion(next);

      if (same || drag.reopen) setAsking(same ? drag.box : next);

      return;
    }

    if (!drag.drawing) {
      if (kind !== "video") return;
      const state = player.getState();

      if (
        state.paused &&
        (titleAt(drag.from.y, state.time) ||
          (live && clips.canEdit && hitGraphic(live, drag.from.x, drag.from.y, state.time)))
      ) {
        pendingPlay.current = window.setTimeout(() => {
          if (player.getState() === state && !session.editing()) player.play();
        }, 225);
      } else player.toggle();

      return;
    }

    const box = boxBetween(drag.from, drag.to);

    if (box.w < MIN_BOX || box.h < MIN_BOX) return;

    const marked = { ...box, at: kind === "video" ? player.getState().time : 0 };
    onRegion(marked);
    setAsking(marked);
  }

  const draft = drag?.kind === "draw" && drag.drawing ? boxBetween(drag.from, drag.to) : undefined;
  const shown = edit ? undefined : drag?.kind === "edit" ? edited(drag) : region;

  /** With a box drawn, a dropped file is about the box; otherwise it goes to the chat. */
  function onFiles(files: ReadonlyArray<DroppedFile>) {
    if (region === undefined) {
      onAttach(files);

      return;
    }

    ask.files.add(files);
    setAsking(region);
  }

  // The request box stays out of the drop area, which would otherwise take its drops too.
  return (
    <>
      <Dropzone
        label={region === undefined ? t.attachments.drop.stage : t.attachments.drop.box}
        onFiles={onFiles}
        className="@container-size flex min-h-0 flex-1 items-center justify-center"
      >
        <div
          style={{ "--ratio": frameRatio }}
          // The captured pointer takes this element's cursor, so it keeps the one the drag began with.
          data-drag={drag?.kind === "edit" ? drag.handle : drag?.kind}
          className="relative aspect-(--ratio) w-[min(100cqw,100cqh*var(--ratio))] touch-none overflow-hidden rounded-3xl bg-muted data-[drag=draw]:cursor-crosshair data-[drag=e]:cursor-ew-resize data-[drag=move]:cursor-move data-[drag=n]:cursor-ns-resize data-[drag=ne]:cursor-nesw-resize data-[drag=nw]:cursor-nwse-resize data-[drag=s]:cursor-ns-resize data-[drag=se]:cursor-nwse-resize data-[drag=sw]:cursor-nesw-resize data-[drag=w]:cursor-ew-resize"
          onMouseDownCapture={(e) => {
            if (e.detail === 1) firstClick.current = player.getState().time;
          }}
          onDoubleClick={(e) => {
            window.clearTimeout(pendingPlay.current);

            if (!live || !(e.target instanceof Element) || e.target.closest("button")) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const hit = titleAt((e.clientY - rect.top) / rect.height, firstClick.current);

            if (!hit) {
              if (!clips.canEdit || region || !drawable) return;

              const graphic = hitGraphic(
                live,
                (e.clientX - rect.left) / rect.width,
                (e.clientY - rect.top) / rect.height,
                firstClick.current,
              );

              if (graphic) {
                player.pause();
                clips.pick({
                  sceneId: graphic.sceneId,
                  layerId: graphic.layer.id,
                  revision: live.revision,
                });
              }

              return;
            }

            if (merging) return;

            session.beginCaption(
              editCaption(live, target, hit.shot, hit.caption),
              firstClick.current,
            );
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => setDrag(undefined)}
        >
          {live ? (
            <CompositionCanvas
              doc={
                edit
                  ? { ...edit.base, editing: true, film: withCaption(edit) }
                  : preview && clips.picked && preview.revision === live.revision
                    ? preview
                    : live
              }
              player={player}
            />
          ) : kind === "video" ? (
            <SourceVideo
              key={src}
              src={src}
              player={player}
              id={ask.item.id}
              media={drawable ? media : undefined}
              poster={poster}
            />
          ) : (
            <img
              src={src}
              alt=""
              className="size-full object-contain"
              onLoad={(e) => {
                const { naturalWidth, naturalHeight } = e.currentTarget;

                if (naturalHeight > 0) setImageRatio(naturalWidth / naturalHeight);
              }}
            />
          )}
          {waiting && !poster ? (
            <div className="pointer-events-none absolute inset-0 grid animate-in place-items-center delay-300 duration-200 fill-mode-backwards fade-in">
              <Spinner className="size-6" />
            </div>
          ) : null}
          <div
            aria-hidden="true"
            className={cn("absolute inset-0", drawable && "cursor-crosshair")}
          />
          {live && clips.picked && !edit && drawable && (
            <LayerHandles player={player} clips={clips} doc={live} onPreview={setPreview} />
          )}
          {edit && <CaptionDrag edit={edit} player={player} />}
          {ghost !== undefined && ghost !== region ? <AreaMark box={ghost} look="ghost" /> : null}
          {pins.map((pin) =>
            pin.feedback.region === undefined ? null : (
              <PinMark
                key={pin.feedback.id}
                player={player}
                pin={pin}
                region={pin.feedback.region}
                onPin={onPin}
              />
            ),
          )}
          {shown !== undefined && draft === undefined ? (
            <RegionBox
              ref={setAnchor}
              player={player}
              region={shown}
              onOpen={() => setAsking(shown)}
              onRemove={() => onRegion(undefined)}
            />
          ) : null}
          {draft === undefined ? null : <AreaMark box={draft} look="draft" />}
          {overlay}
        </div>
      </Dropzone>
      {edit || region === undefined ? null : (
        <BoxPrompt
          ask={ask}
          open={asking === region}
          onClose={() => setAsking(undefined)}
          anchor={anchor}
          side={region.x + region.w / 2 < 0.5 ? "right" : "left"}
        />
      )}
    </>
  );
}
