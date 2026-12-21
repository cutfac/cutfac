import { Option } from "effect";
import { EllipsisIcon, GripVerticalIcon, PanelsTopLeftIcon, VideoIcon, XIcon } from "lucide-react";
import { useRef, useState, type RefObject } from "react";

import { ItemPointerPicker } from "@/components/item-pointer-picker";
import { attachAndOpen, usePointerDrag } from "@/components/item-pointer-provider";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import type { ItemPointer } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { holdFrame, releaseFrame } from "../../lib/pointer-frames.ts";
import { cutRef, describeTarget, isEmptyTarget, type Target } from "../../lib/target.ts";

interface CapturedSelection {
  key: string;
  pointer: ItemPointer;
  frame: Promise<Option.Option<Blob>>;
}

export type SelectionGrip =
  | { reason: string; capture?: never }
  | { reason?: never; capture: () => CapturedSelection };

interface Props {
  target: Target;
  selectionLabel: string | undefined;
  grip: SelectionGrip | undefined;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onClearTarget: () => void;
  onOpenCut: (() => void) | undefined;
}

export function SelectionPill({
  target,
  selectionLabel,
  grip,
  inputRef,
  onClearTarget,
  onOpenCut,
}: Props) {
  const t = useMessages();

  if (isEmptyTarget(target) && !selectionLabel) return null;

  const label =
    selectionLabel ?? describeTarget(target, t.target.boxAt, (cut) => t.strip.cutsLabel(cut));

  return (
    <div className="flex w-fit flex-wrap items-center gap-1">
      <span className="flex w-fit max-w-full items-center gap-1 rounded-full bg-selection p-0.5 text-xs font-medium text-selection-foreground tabular-nums">
        {grip?.capture ? (
          <SelectionHandle capture={grip.capture} inputRef={inputRef}>
            {label}
          </SelectionHandle>
        ) : grip ? (
          <>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant={null}
                    pill
                    size="icon-xs"
                    disabled
                    focusableWhenDisabled
                    aria-label={t.pointers.grip}
                    aria-description={grip.reason}
                  />
                }
              >
                <GripVerticalIcon className="size-3.5 opacity-50" />
              </TooltipTrigger>
              <TooltipContent>{grip.reason}</TooltipContent>
            </Tooltip>
            {label}
          </>
        ) : (
          <span className="pl-2">{label}</span>
        )}
        <Button
          variant="ghost"
          pill
          size="icon-xs"
          aria-label={t.composer.clear}
          onClick={onClearTarget}
        >
          <XIcon />
        </Button>
      </span>
      {onOpenCut && Option.isSome(cutRef(target)) ? (
        <Button variant="soft" pill size="xs" title={t.strip.openOnCanvasTip} onClick={onOpenCut}>
          <PanelsTopLeftIcon />
          {t.strip.openOnCanvas}
        </Button>
      ) : null}
    </div>
  );
}

function SelectionHandle({
  capture,
  inputRef,
  children,
}: {
  capture: () => CapturedSelection;
  inputRef: Props["inputRef"];
  children: string;
}) {
  const t = useMessages().pointers;
  const drag = usePointerDrag();
  const dragging = useRef<string>(null);
  const menu = useRef<CapturedSelection>(null);
  const [picked, pick] = useState<CapturedSelection | null>(null);

  return (
    <>
      <Button
        variant="ghost"
        pill
        size="icon-xs"
        aria-label={t.grip}
        title={t.grip}
        draggable
        className="cursor-grab active:cursor-grabbing"
        onDragStart={(event) => {
          const { key, pointer, frame } = capture();
          drag(event, pointer);

          if (event.defaultPrevented) return;

          dragging.current = key;
          holdFrame(key, frame);
          const pill = event.currentTarget.parentElement;

          if (pill) event.dataTransfer.setDragImage?.(pill, 14, 14);
        }}
        onDragEnd={(event) => {
          if (dragging.current && event.dataTransfer.dropEffect === "none")
            releaseFrame(dragging.current);
          dragging.current = null;
        }}
        onClick={() => pick(capture())}
      >
        <GripVerticalIcon className="size-3.5" />
      </Button>
      {children}
      <DropdownMenu
        onOpenChange={(open) => {
          menu.current = open ? capture() : null;
        }}
      >
        <DropdownMenuTrigger
          render={<Button variant="ghost" pill size="icon-xs" aria-label={t.menu} />}
        >
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="w-max">
          <DropdownMenuItem
            onClick={() => {
              pick(menu.current);
              menu.current = null;
            }}
          >
            <VideoIcon />
            {t.menu}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ItemPointerPicker
        open={picked !== null}
        inputRef={inputRef}
        onOpenChange={(open) => {
          if (!open) pick(null);
        }}
        input={{
          ownerId: picked?.pointer.item.id,
          pointers: [],
          onRemove: () => {},
          onAdd: ({ item }) => {
            if (!picked) return;
            holdFrame(picked.key, picked.frame);
            attachAndOpen(item.id, picked.pointer);
          },
        }}
      />
    </>
  );
}
