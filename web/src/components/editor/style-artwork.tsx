import { createContext, use, useState } from "react";

import { cn } from "@/lib/utils";

import type { StyleFrame } from "../../../../src/core/styleFrame.ts";
import { fileUrl } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { Box } from "../../lib/box.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { useStoryInteraction } from "./story-interaction.tsx";

/**
 * The open item's folder, from the view's own item state. The session's item is set after the first
 * render and cleared when the workspace changes, without notifying, so memoized artwork reading it
 * would stay on the missing-file message.
 */
export const ItemDir = createContext<string | undefined>(undefined);

function useItemDir() {
  const fromView = use(ItemDir);
  const fromSession = useEditorSession().item?.dir;

  return fromView ?? fromSession;
}

function focus(width: number, height: number, region?: Box) {
  if (!region) return { x: 0, y: 0, w: width, h: height };
  const x = Math.max(0, region.x - region.w * 0.12);
  const y = Math.max(0, region.y - region.h * 0.12);
  const right = Math.min(1, region.x + region.w * 1.12);
  const bottom = Math.min(1, region.y + region.h * 1.12);

  return { x: x * width, y: y * height, w: (right - x) * width, h: (bottom - y) * height };
}

function ArtworkLayer({
  layer,
  path,
  missing,
}: {
  layer: StyleFrame["layers"][number];
  path: string;
  missing: () => void;
}) {
  const [retry, setRetry] = useState(false);

  return (
    <image
      data-layer={layer.id}
      x={Math.round(layer.x - layer.width / 2)}
      y={Math.round(layer.y - layer.height / 2)}
      width={layer.width}
      height={layer.height}
      preserveAspectRatio="none"
      href={fileUrl(path, retry ? 1 : undefined)}
      onError={() => (retry ? missing() : setRetry(true))}
    />
  );
}

export function StyleArtwork({
  frame,
  title,
  region,
  isolate,
}: {
  isolate?: string | undefined;
  frame: StyleFrame;
  title: string;
  region?: Box | undefined;
}) {
  const dir = useItemDir();
  const t = useMessages().story;
  const [failed, setFailed] = useState("");
  const { width, height, layers, background } = frame;
  const { x, y, w, h } = focus(width, height, region);

  if (!dir || layers.some((layer) => layer.src === failed))
    return (
      <span role="alert" className="text-xs leading-normal text-destructive">
        {t.colorMissing}
      </span>
    );

  return (
    <svg
      viewBox={[x, y, w, h].join(" ")}
      style={{ "--ratio": w / h }}
      aria-label={title}
      className={
        region
          ? "pointer-events-none aspect-(--ratio) w-[min(100cqw,100cqh*var(--ratio))] overflow-hidden"
          : "pointer-events-none size-full"
      }
      data-style-frame
    >
      <title>{title}</title>
      <rect width={width} height={height} fill={background} />
      {layers
        .filter((l) => !isolate || l.id === isolate)
        .map((layer) => (
          <ArtworkLayer
            key={layer.id + ":" + layer.src}
            layer={layer}
            path={dir + "/" + layer.src}
            missing={() => setFailed(layer.src)}
          />
        ))}
    </svg>
  );
}

export function StyleLayers({ frame }: { frame: StyleFrame }) {
  const { state, dispatch } = useStoryInteraction();
  const dir = useItemDir();
  const t = useMessages().story;

  if (!dir) return null;

  return (
    <div className="grid shrink-0 gap-1.5">
      <p className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium">{t.layered}</span>
        <span className="text-muted-foreground">{t.layerHint}</span>
      </p>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {frame.layers.map((layer) => (
          <button
            key={layer.id}
            type="button"
            aria-pressed={state.context.layer === layer.id}
            aria-label={t.isolate(layer.id)}
            title={t.isolate(layer.id)}
            className={cn(
              "grid w-16 shrink-0 gap-1 overflow-hidden rounded-xl border p-1 text-xs hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-selection focus-visible:ring-inset",
              state.context.layer === layer.id ? "border-brand bg-brand/10" : "bg-muted/70",
            )}
            onClick={() => dispatch({ type: "isolate", layer: layer.id })}
          >
            <img
              draggable={false}
              alt=""
              className="h-12 w-full min-w-0 object-contain"
              src={fileUrl(dir + "/" + layer.src)}
            />
            <span className="truncate">{layer.id}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
