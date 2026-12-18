import { XIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";

import { cn } from "@/lib/utils";

import type { Feedback, Region } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { Box } from "../../lib/box.ts";
import { usePlayer, type Player } from "../../lib/player.ts";
import type { Pin } from "../../lib/requests.ts";
import { percent } from "../../lib/target.ts";
import { formatEdge } from "../../lib/time.ts";
import { PinBadge, usePinTitle } from "./pin.tsx";

const BOX_NEAR = 0.15;

/** The playhead is at the box's frame, or close enough that the box still marks it. */
const useNearBox = (player: Player, region: Region) =>
  usePlayer(player, (state) => Math.abs(state.time - region.at) <= BOX_NEAR);

/** A request's number at its box's corner; it opens the request in the chat. */
export function PinMark({
  player,
  pin,
  region,
  onPin,
}: {
  player: Player;
  pin: Pin;
  region: Region;
  onPin: (feedback: Feedback) => void;
}) {
  const near = useNearBox(player, region);
  const title = usePinTitle()(pin);

  return (
    <button
      type="button"
      style={{ "--x": percent(region.x), "--y": percent(region.y) }}
      data-near={near}
      title={title}
      aria-label={title}
      className="absolute top-(--y) left-(--x) m-1 rounded-full transition-opacity outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-[near=false]:opacity-50"
      onClick={() => onPin(pin.feedback)}
    >
      <PinBadge pin={pin} />
    </button>
  );
}

/** Each edge's grip: a strip across it, wider than the line, with the cursor for its direction. */
const EDGES = [
  ["n", "inset-x-2 top-0 h-4 -translate-y-1/2 cursor-ns-resize"],
  ["s", "inset-x-2 bottom-0 h-4 translate-y-1/2 cursor-ns-resize"],
  ["w", "inset-y-2 left-0 w-4 -translate-x-1/2 cursor-ew-resize"],
  ["e", "inset-y-2 right-0 w-4 translate-x-1/2 cursor-ew-resize"],
] as const;

/** Each corner's grip, centred on the corner, with the cursor for its diagonal. */
const CORNERS = [
  ["nw", "top-0 left-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize"],
  ["ne", "top-0 right-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize"],
  ["sw", "bottom-0 left-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize"],
  ["se", "right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize"],
] as const;

/** The box that will be sent: move it by its inside, resize it by its edges and corners. */
export function RegionBox({
  ref,
  player,
  region,
  onRemove,
  onOpen,
}: {
  ref: Ref<HTMLDivElement>;
  player: Player;
  region: Region;
  onRemove: () => void;
  onOpen: () => void;
}) {
  const near = useNearBox(player, region);
  const t = useMessages();

  return (
    <AreaMark ref={ref} box={region} look="set" near={near}>
      <div data-handle="move" className="pointer-events-auto absolute inset-0 cursor-move" />
      {EDGES.map(([handle, place]) => (
        <div
          key={handle}
          data-handle={handle}
          className={`pointer-events-auto absolute ${place}`}
        />
      ))}
      {CORNERS.map(([handle, place]) => (
        // The grip is wider than the dot it shows, so a corner is easy to catch.
        <div
          key={handle}
          data-handle={handle}
          className={`pointer-events-auto absolute flex size-6 items-center justify-center ${place}`}
        >
          <div className="size-3 rounded-full border-2 border-selection bg-background" />
        </div>
      ))}
      <div
        className={cn(
          "pointer-events-auto absolute flex items-center gap-0.5 rounded-lg bg-selection p-0.5 text-xs font-medium whitespace-nowrap text-selection-foreground",
          region.y > 0.14
            ? "bottom-full mb-2"
            : region.y + region.h < 0.86
              ? "top-full mt-2"
              : "top-2",
          region.x > 0.6 ? "right-0" : "left-0",
        )}
      >
        <button
          type="button"
          className="rounded-md px-1.5 py-0.5 tabular-nums hover:bg-foreground/10"
          title={t.target.goToBox}
          onClick={() => {
            player.pause();
            player.seek(region.at);
            onOpen();
          }}
        >
          {formatEdge(region.at)}
        </button>
        <button
          type="button"
          aria-label={t.target.removeBox}
          // Shown while the box is pointed at, or its label has focus, so the time stands alone.
          className="hidden rounded-md p-1 group-focus-within/box:block group-hover/box:block hover:bg-foreground/10"
          onClick={onRemove}
        >
          <XIcon className="size-3" />
        </button>
      </div>
    </AreaMark>
  );
}

/**
 * A box over the frame. Its place comes in as custom properties so the classes stay static:
 * `ghost` is a past request's box, `draft` the one being drawn, `set` the one that will be sent.
 */
export function AreaMark({
  ref,
  box,
  look,
  near = true,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  box: Box;
  look: "ghost" | "draft" | "set";
  near?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      ref={ref}
      style={{
        "--x": percent(box.x),
        "--y": percent(box.y),
        "--w": percent(box.w),
        "--h": percent(box.h),
      }}
      data-look={look}
      data-near={near}
      className="group/box pointer-events-none absolute top-(--y) left-(--x) h-(--h) w-(--w) rounded-sm border-2 border-selection transition-opacity data-[look=draft]:bg-selection/15 data-[look=ghost]:border-dashed data-[look=ghost]:border-selection/80 data-[look=set]:bg-selection/10 data-[look=set]:shadow-spotlight data-[near=false]:opacity-40"
    >
      {children}
    </div>
  );
}
