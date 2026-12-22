import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useState, type CSSProperties } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useMessages } from "../../i18n/index.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import type { Pin } from "../../lib/requests.ts";
import { useCanvasDetach, useCanvasWindow } from "./canvas-window.tsx";
import { focusChatRequest } from "./chat-focus.tsx";
import { PinBadge, usePinTitle } from "./pin.tsx";

function FigurePin({ pin }: { pin: Pin }) {
  const view = useCanvasWindow();
  const session = useEditorSession();
  const detach = useCanvasDetach();
  const t = useMessages();
  const pinTitle = usePinTitle();
  const [open, setOpen] = useState(false);
  const title = pinTitle(pin);

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger
        type="button"
        data-figure-ui=""
        data-figure-pin-ui=""
        data-figure-pin={pin.feedback.id}
        title={title}
        aria-label={title}
        onPointerDown={(event) => event.stopPropagation()}
        className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <PinBadge
          pin={pin}
          // oxlint-disable-next-line shadcn/no-arbitrary-values -- a 16px pin badge needs 10px digits
          className="h-4 min-w-4 px-1 text-[10px] leading-none transition-transform hover:scale-105"
        />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal container={view.document.body}>
        <PopoverPrimitive.Positioner sideOffset={6} align="end" className="isolate z-50">
          <PopoverPrimitive.Popup
            data-figure-ui=""
            data-figure-pin-ui=""
            onPointerDown={(event) => event.stopPropagation()}
            className="flex w-64 flex-col gap-2 rounded-2xl bg-popover p-3 text-popover-foreground shadow-lg ring-1 ring-foreground/5 outline-none"
          >
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <PinBadge pin={pin} />
              <span>{t.pins.state[pin.state]}</span>
            </div>
            <SelectionArea
              aria-label={t.canvasFigures.pinPromptLabel}
              className="max-h-40 overflow-y-auto text-xs break-words whitespace-pre-wrap text-foreground"
            >
              {pin.feedback.body}
            </SelectionArea>
            <div className="flex justify-end">
              <Button
                size="xs"
                variant="secondary"
                onClick={() => {
                  setOpen(false);
                  focusChatRequest(session, pin.feedback.id, detach?.detached ?? false);
                }}
              >
                {t.canvasFigures.pinViewInChat}
              </Button>
            </div>
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

/** Compact numbered pins for the requests still in play on a figure. */
export function FigurePinCluster({
  pins,
  className,
  style,
}: {
  pins: readonly Pin[];
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div style={style} className={cn("flex items-center gap-0.5 select-none", className)}>
      {pins.map((pin) => (
        <FigurePin key={pin.feedback.id} pin={pin} />
      ))}
    </div>
  );
}
