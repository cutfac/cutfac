import { Option } from "effect";
import { PinIcon, TriangleAlertIcon, VideoIcon, XIcon } from "lucide-react";
import { useContext, useSyncExternalStore, type ReactNode } from "react";

import { usePointerLabels } from "@/components/item-pointer-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import type { ItemPointer, PointerObservation } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { partLabel, pointerKey, pointerName, wholeVersion } from "../../lib/item-pointer.ts";
import { frameUrl, releaseFrame, watchFrames } from "../../lib/pointer-frames.ts";
import { PinDraft } from "./kept-row.tsx";

const chipLook = { variant: "secondary", pill: true, className: "h-6 max-w-64" } as const;

/** The title a sent request saw for its `index`th attachment, if it still names that video. */
const seenTitle = (
  seen: ReadonlyArray<PointerObservation> | undefined,
  index: number,
  pointer: ItemPointer,
): Option.Option<string> =>
  Option.fromUndefinedOr(seen?.[index]).pipe(
    Option.filter((entry) => entry.id === pointer.item.id),
    Option.map((entry) => entry.title),
  );

export function PointerChips({
  pointers,
  seen,
  onRemove,
}: {
  pointers: ReadonlyArray<ItemPointer>;
  /** What a sent request saw, in the order of `pointers`. */
  seen?: ReadonlyArray<PointerObservation>;
  onRemove?: (key: string) => void;
}): ReactNode {
  const t = useMessages();
  const label = usePointerLabels();
  const pin = useContext(PinDraft);

  if (!pointers.length) return null;

  return (
    <ul className="flex min-w-0 flex-wrap gap-1.5">
      {pointers.map((pointer, index) => {
        const key = pointerKey(pointer);
        const sentTitle = Option.getOrUndefined(seenTitle(seen, index, pointer));
        const { title, status, state } = label(pointer, sentTitle);
        const warning = state === "missing" || state === "replaced" ? t.pointers[state] : undefined;
        const value = Option.getOrUndefined(status);
        const badge = value === "done" || value === "archived" ? t.status[value] : undefined;
        const { part } = pointer;
        const name = pointerName(pointer, title, t);

        const chip = (
          <>
            <VideoIcon />
            {warning ? (
              <Badge variant="destructive" pill>
                <TriangleAlertIcon />
                {warning}
              </Badge>
            ) : badge ? (
              <Badge variant="outline" pill>
                {badge}
              </Badge>
            ) : null}
            <span className="truncate">{name}</span>
            {pin && onRemove && !part && (
              <Button
                variant="ghost"
                pill
                size="icon-xs"
                className="size-5"
                title={t.kept.pin}
                aria-label={`${t.kept.pin}: ${title}`}
                onClick={() => pin(pointer)}
              >
                <PinIcon />
              </Button>
            )}
            {onRemove === undefined ? null : (
              <Button
                variant="ghost"
                pill
                size="icon-xs"
                className="size-5"
                data-icon="inline-end"
                aria-label={t.attachments.detach(name)}
                onClick={() => {
                  onRemove(key);
                  releaseFrame(key);
                }}
              >
                <XIcon />
              </Button>
            )}
          </>
        );

        return (
          <li key={key} className="min-w-0">
            {onRemove === undefined || part === undefined ? (
              <Badge
                {...chipLook}
                title={[name, pointer.item.id, warning ?? badge].filter(Boolean).join(" · ")}
              >
                {chip}
              </Badge>
            ) : (
              <Tooltip>
                <TooltipTrigger render={<Badge {...chipLook} />}>{chip}</TooltipTrigger>
                <TooltipContent className="max-w-sm">
                  <FrameCard title={title} part={part} />
                </TooltipContent>
              </Tooltip>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A part about to be sent: the frame captured when it was taken, and what goes with it. */
function FrameCard({ title, part }: { title: string; part: NonNullable<ItemPointer["part"]> }) {
  const t = useMessages();
  const url = () => Option.getOrUndefined(frameUrl(part.key));
  const frame = useSyncExternalStore(watchFrames, url, url);

  const hint = wholeVersion(part)
    ? t.pointers.hoverVersion
    : frame === undefined
      ? t.pointers.hoverNoFrame
      : t.pointers.hover;

  return (
    <span className="flex items-start gap-3 py-1">
      {frame === undefined ? null : (
        <img src={frame} alt="" className="max-h-24 max-w-24 shrink-0 rounded-lg object-contain" />
      )}
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-medium">{title}</span>
        <span className="tabular-nums">{partLabel(part, t)}</span>
        <span className="opacity-70">{hint}</span>
      </span>
    </span>
  );
}
