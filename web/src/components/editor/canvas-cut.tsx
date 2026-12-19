import { cn } from "@/lib/utils";

import type { Shot } from "../../lib/storyboard.ts";
import { StoryDrawing } from "./story-shot.tsx";

export function ReadOnlyCut({ shot, className }: { shot: Shot; className?: string }) {
  const heading = shot.line.trim() || shot.purpose.trim() || shot.visual;
  const picture = shot.still ?? shot.frame;
  const portrait = picture !== undefined && picture.width < picture.height;
  const ratio = picture === undefined ? 15 / 8 : picture.width / picture.height;

  return (
    <article
      className={cn(
        "flex size-full min-h-0 flex-col rounded-3xl border bg-card p-3 text-card-foreground shadow-sm",
        className,
      )}
    >
      <div className={cn("flex min-h-0 flex-1 gap-2", !portrait && "flex-col")}>
        <div
          className={cn(
            "@container-size flex shrink-0 items-center justify-center",
            portrait ? "h-full w-1/2" : "h-32 w-full",
          )}
        >
          <div
            style={{ "--ratio": ratio }}
            className="relative flex aspect-(--ratio) w-[min(100cqw,100cqh*var(--ratio))] shrink-0 items-center justify-evenly overflow-hidden rounded-2xl bg-muted text-5xl leading-none"
          >
            <StoryDrawing shot={shot} />
          </div>
        </div>
        <div
          className={cn(
            "grid min-h-0 min-w-0 content-start gap-1 wrap-anywhere break-keep",
            portrait && "self-center",
          )}
        >
          <p className="line-clamp-2 text-base leading-5 font-semibold" title={heading}>
            {heading}
          </p>
          {heading !== shot.visual && (
            <p className="line-clamp-3 text-sm text-muted-foreground" title={shot.visual}>
              {shot.visual}
            </p>
          )}
        </div>
      </div>
    </article>
  );
}
