import { PaperclipIcon, PlusIcon, VideoIcon } from "lucide-react";
import { useRef, type RefObject } from "react";

import { useNearView } from "@/components/editor/history-preview";
import { usePointerItems } from "@/components/item-pointer-provider";
import { StatusDot } from "@/components/status-dot";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroupButton } from "@/components/ui/input-group";
import { composing } from "@/lib/utils";

import type { ItemSummary } from "../api.ts";
import { useMessages } from "../i18n/index.ts";
import { pointerKey, pointerOf, type PointerInput } from "../lib/item-pointer.ts";
import { LiveState } from "../lib/live.ts";
import { Thumbnail } from "../views/Thumbnail.tsx";

export function AttachMenu({
  files,
  choose,
}: {
  files: () => void;
  choose: (() => void) | undefined;
}) {
  const t = useMessages();
  const label = choose ? t.pointers.add : t.attachments.attach;

  const button = (
    <InputGroupButton
      variant="quiet"
      size="icon-sm"
      title={label}
      aria-label={label}
      onClick={choose ? undefined : files}
    >
      <PlusIcon />
    </InputGroupButton>
  );

  if (!choose) return button;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={button} />
      <DropdownMenuContent side="top" align="start" className="min-w-52">
        <DropdownMenuItem onClick={files}>
          <PaperclipIcon />
          {t.pointers.files}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={choose}>
          <VideoIcon />
          {t.pointers.choose}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Poster({ item }: { item: ItemSummary }) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useNearView(ref);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="size-9 shrink-0 overflow-hidden rounded-lg bg-muted *:size-full *:rounded-none *:object-cover"
    >
      {near && <Thumbnail item={item} overlay />}
    </div>
  );
}

const normalized = (text: string) => text.normalize().trim().toLowerCase();

function Choices({
  ownerId,
  pointers,
  onAdd,
}: Pick<PointerInput, "ownerId" | "pointers" | "onAdd">) {
  const t = useMessages();
  const { state, data } = usePointerItems();
  const attached = new Set(pointers.map(pointerKey));

  const videos = (data ?? [])
    .filter((item) => item.id !== ownerId && !attached.has(pointerKey(pointerOf(item))))
    .toSorted((a, b) => b.updatedAt - a.updatedAt);

  const groups = [
    {
      title: t.nav.inProgress,
      items: videos.filter((v) => v.status !== "done" && v.status !== "archived"),
    },
    { title: t.status.done, items: videos.filter((v) => v.status === "done") },
    { title: t.status.archived, items: videos.filter((v) => v.status === "archived") },
  ];

  return (
    <Command
      label={t.pointers.title}
      filter={(id, search, keywords) =>
        [id, ...(keywords ?? [])].some((text) => normalized(text).includes(normalized(search)))
          ? 1
          : 0
      }
      onKeyDownCapture={(event) => {
        if (composing(event)) event.stopPropagation();
      }}
    >
      <CommandInput placeholder={t.pointers.search} />
      <CommandList className="max-h-[min(26rem,55vh)]">
        <CommandEmpty>
          {LiveState.$is("Loading")(state)
            ? t.pointers.loading
            : LiveState.$is("Failed")(state) && data === undefined
              ? t.board.loadError
              : t.pointers.empty}
        </CommandEmpty>
        {groups.map(
          ({ title, items }) =>
            items.length > 0 && (
              <CommandGroup key={title} heading={title}>
                {items.map((item) => (
                  <CommandItem
                    key={item.id}
                    value={item.id}
                    keywords={[item.title]}
                    onSelect={() => onAdd(pointerOf(item))}
                  >
                    <Poster item={item} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{item.title}</span>
                      <span className="truncate text-xs text-muted-foreground">{item.id}</span>
                    </span>
                    <StatusDot status={item.status} />
                    <span className="text-xs text-muted-foreground">{t.status[item.status]}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ),
        )}
      </CommandList>
    </Command>
  );
}

export function ItemPointerPicker({
  input,
  open,
  onOpenChange,
  inputRef,
}: {
  input: PointerInput;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const t = useMessages();

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(shown) => {
        if (!shown) inputRef.current?.focus();
      }}
      title={t.pointers.title}
      description={t.pointers.description}
      className="top-[18%]"
    >
      <Choices
        ownerId={input.ownerId}
        pointers={input.pointers}
        onAdd={(pointer) => {
          input.onAdd(pointer);
          onOpenChange(false);
        }}
      />
    </CommandDialog>
  );
}
