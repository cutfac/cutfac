import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { cn } from "@/lib/utils";

import { fileUrl } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { RenderState } from "../../lib/render.ts";

interface Frame {
  readonly src: string;
  readonly ratio: number;
}

function followVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);

  return () => document.removeEventListener("visibilitychange", notify);
}

/** Let a late or unreadable frame drop without interrupting the last one on screen. */
export function RenderImage({
  preview,
  compact = false,
  children,
}: {
  preview: RenderState["preview"];
  compact?: boolean;
  children?: ReactNode;
}) {
  const t = useMessages();
  const visible = useSyncExternalStore(followVisibility, () => !document.hidden);
  const src = visible && preview ? fileUrl(preview.file, preview.version) : undefined;
  const [frames, setFrames] = useState<readonly Frame[]>([]);

  useEffect(() => {
    if (src === undefined) return;

    let active = true;
    const image = new Image();

    image.src = src;
    image.decode().then(
      () => {
        if (!active) return;
        const ratio = image.naturalWidth / image.naturalHeight;

        setFrames((shown) =>
          shown.at(-1)?.src === src ? shown : [...shown.slice(-1), { src, ratio }],
        );
      },
      () => {},
    );

    return () => {
      active = false;
    };
  }, [src]);

  if (frames.length === 0) return children;

  return (
    <div
      className={cn(
        "@container-size relative min-h-0",
        compact ? "h-full w-full" : "w-full flex-1",
      )}
    >
      {frames.map((frame, index) => (
        <div
          key={frame.src}
          className={cn(
            "absolute inset-0 flex items-center justify-center motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in",
            compact ? "bg-card" : "bg-background",
          )}
        >
          <img
            src={frame.src}
            alt={index === frames.length - 1 ? t.item.preview : ""}
            style={{ "--ratio": frame.ratio }}
            className={cn(
              "aspect-(--ratio) w-[min(100cqw,100cqh*var(--ratio))] object-contain",
              compact ? "rounded-2xl" : "rounded-3xl",
            )}
          />
        </div>
      ))}
    </div>
  );
}
