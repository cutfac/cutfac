import { Result } from "effect";
import { CheckIcon, ImageIcon, LayersIcon, SquareIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

import type { ClipCommand } from "../../../../src/core/clipCommands.ts";
import {
  frameAt,
  layerBounds,
  placement,
  timeline,
  totalFrames,
  type Composition,
} from "../../../../src/core/composition.ts";
import { useMessages } from "../../i18n/index.ts";
import { framesOf, previewCommand } from "../../lib/clip-edit.ts";
import type { LiveFilm } from "../../lib/composition-preview.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { sendFailed } from "../../lib/notify.ts";
import { cancelCause, markCause } from "../../lib/paint-timing.ts";
import { usePlayer, type Player } from "../../lib/player.ts";
import { percent } from "../../lib/target.ts";
import type { ClipEditing } from "./use-clip-editing.ts";

export function graphicsAt(film: Composition, time: number) {
  const frame = Math.min(totalFrames(film) - 1, frameAt(film.fps, time));
  const shot = timeline(film).find((s) => s.until > frame);

  if (!shot) return [];
  const { scene, from } = shot;
  const index = frame - from;

  return scene.layers.toReversed().flatMap((layer) => {
    if (layer.kind === "text" || layer.opacity === 0) return [];
    const span = placement(layer, scene.frames);

    if (index < span.from || index >= span.until) return [];

    return [
      {
        sceneId: scene.id,
        layer,
        frame,
        range: { from: from + span.from, until: from + span.until },
        bounds: layerBounds(layer, span, index, film.width),
      },
    ];
  });
}

export function hitGraphic(doc: LiveFilm, x: number, y: number, time: number) {
  const { film } = doc;

  return graphicsAt(film, time).find(
    ({ bounds: b }) =>
      b.x <= x * film.width &&
      x * film.width < b.x + b.width &&
      b.y <= y * film.height &&
      y * film.height < b.y + b.height,
  );
}

interface LayerProps {
  doc: LiveFilm;
  clips: ClipEditing;
  player: Player;
}

export function LayerMenu({ doc, clips, player }: LayerProps) {
  const t = useMessages().render;
  const [time, setTime] = useState<number>();

  if (!doc.film.scenes.some((s) => s.layers.some((l) => l.kind !== "text"))) return null;
  const graphics = time === undefined ? [] : graphicsAt(doc.film, time);

  if (clips.picked)
    return (
      <Button size="xs" variant="soft" onClick={() => clips.pick(undefined)}>
        <CheckIcon data-icon="inline-start" />
        {t.finishLayer}
      </Button>
    );

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          player.pause();
          setTime(player.getState().time);
        }
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            size="xs"
            variant="soft"
            disabled={!clips.canEdit}
            title={t.pickLayer}
            aria-label={t.pickLayer}
          />
        }
      >
        <LayersIcon data-icon="inline-start" />
        {t.layers}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {graphics.map(({ sceneId, layer }) => (
          <DropdownMenuItem
            key={layer.id}
            onClick={() => clips.pick({ sceneId, layerId: layer.id, revision: doc.revision })}
          >
            {layer.kind === "image" ? <ImageIcon /> : <SquareIcon />}
            <span className="truncate">{layer.id}</span>
          </DropdownMenuItem>
        ))}
        {!graphics.length ? <DropdownMenuItem disabled>{t.noLayer}</DropdownMenuItem> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type Mode = "move" | "resize";

const limit = (d: number, start: number, end: number) =>
  Math.min(16384 - Math.max(start, end), Math.max(-16384 - Math.min(start, end), d));

export function LayerHandles({
  doc,
  clips,
  player,
  onPreview,
}: LayerProps & { onPreview: (value: LiveFilm | undefined) => void }) {
  const pick = clips.picked;
  const time = usePlayer(player, (s) => (pick ? s.time : undefined));
  const t = useMessages().render;
  const [target] = useSessionField("target");

  const drag = useRef<
    { x: number; y: number; mode: Mode; node: HTMLElement; revision: string } | undefined
  >(undefined);

  const [offset, setOffset] = useState<{ dx: number; dy: number; mode: Mode }>();

  if (time === undefined || !pick || !clips.doc) return null;
  const base = clips.doc;
  const { film } = base;

  const graphic = graphicsAt(film, time).find(
    (s) => s.sceneId === pick.sceneId && s.layer.id === pick.layerId,
  );

  if (!graphic) return null;
  const { bounds, range: span, frame, layer } = graphic;
  const selected = framesOf(film, target);
  const range = selected && selected.from <= frame && frame < selected.until ? selected : span;
  const subject = { sceneId: pick.sceneId, layerId: pick.layerId, range };
  const { width, height } = film;

  const box =
    offset?.mode === "resize"
      ? { ...bounds, width: bounds.width + offset.dx * 2, height: bounds.height + offset.dy * 2 }
      : { ...bounds, x: bounds.x + (offset?.dx ?? 0), y: bounds.y + (offset?.dy ?? 0) };

  function command(mode: Mode, dx: number, dy: number) {
    if (mode === "move")
      return {
        kind: mode,
        ...subject,
        dx: limit(dx, layer.x, layer.toX ?? layer.x),
        dy: limit(dy, layer.y, layer.toY ?? layer.y),
      } satisfies ClipCommand;

    return {
      kind: mode,
      ...subject,
      width: Math.min(4096, Math.max(2, layer.width + 2 * dx)),
      height: Math.min(4096, Math.max(2, layer.height + 2 * dy)),
    } satisfies ClipCommand;
  }

  function finish() {
    cancelCause("drag");
    drag.current = undefined;
    setOffset(undefined);
    onPreview(undefined);
  }

  function pointer(e: PointerEvent<HTMLButtonElement>, done: boolean) {
    const start = drag.current;

    if (!start) return;

    if (doc.revision !== start.revision) return finish();
    const size = start.node.getBoundingClientRect();
    const dx = Math.round(((e.clientX - start.x) * width) / size.width);
    const dy = Math.round(((e.clientY - start.y) * height) / size.height);
    const change = command(start.mode, dx, dy);

    if (done) {
      finish();

      if (dx || dy) clips.apply(() => change);

      return;
    }

    markCause("drag", e.timeStamp);
    const result = previewCommand(base, change);

    if (Result.isFailure(result)) {
      cancelCause("drag");
      finish();
      sendFailed(new Error(result.failure));

      return;
    }

    setOffset(
      change.kind === "move"
        ? { mode: change.kind, dx: change.dx, dy: change.dy }
        : {
            mode: change.kind,
            dx: (change.width - bounds.width) / 2,
            dy: (change.height - bounds.height) / 2,
          },
    );
    onPreview(result.success);
  }

  function keys(e: KeyboardEvent<HTMLButtonElement>, mode: Mode) {
    if (e.key === "Escape") {
      e.stopPropagation();
      finish();
      clips.pick(undefined);

      return;
    }

    const step = e.shiftKey ? 10 : 1;

    const directions = new Map<string, [number, number]>([
      ["ArrowLeft", [-step, 0]],
      ["ArrowRight", [step, 0]],
      ["ArrowUp", [0, -step]],
      ["ArrowDown", [0, step]],
    ]);

    const delta = directions.get(e.key);

    if (!delta) return;
    const [dx, dy] = delta;
    e.preventDefault();
    e.stopPropagation();
    clips.apply(() => command(mode, dx, dy));
  }

  const controls = {
    disabled: !clips.canEdit,
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      player.pause();
      const button = e.currentTarget;
      const mode = button.dataset.mode === "resize" ? "resize" : "move";
      const node = button.parentElement?.parentElement;

      if (!node) return;
      button.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, y: e.clientY, mode, node, revision: doc.revision };
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => pointer(e, false),
    onPointerUp: (e: PointerEvent<HTMLButtonElement>) => pointer(e, true),
    onPointerCancel: finish,
  };

  return (
    <div
      className="absolute top-(--y) left-(--x) z-10 h-(--h) w-(--w) touch-none rounded-sm ring-2 ring-selection"
      style={{
        "--x": percent((offset?.mode === "resize" ? bounds.x - offset.dx : box.x) / width),
        "--y": percent((offset?.mode === "resize" ? bounds.y - offset.dy : box.y) / height),
        "--w": percent(Math.max(2, box.width) / width),
        "--h": percent(Math.max(2, box.height) / height),
      }}
    >
      <button
        type="button"
        {...controls}
        data-mode="move"
        onKeyDown={(e) => keys(e, "move")}
        aria-label={t.moveLayer}
        title={t.moveLayer}
        className="absolute inset-0 cursor-move touch-none hover:bg-selection/10 focus-visible:ring-2 focus-visible:ring-selection"
      />
      <button
        type="button"
        {...controls}
        data-mode="resize"
        onKeyDown={(e) => keys(e, "resize")}
        aria-label={t.resizeLayer}
        title={t.resizeLayer}
        className="absolute -right-1 -bottom-1 size-4 cursor-nwse-resize touch-none rounded-full border-2 border-background bg-selection hover:brightness-110 focus-visible:ring-2 focus-visible:ring-selection"
      />
    </div>
  );
}
