import { PlusIcon, TriangleAlertIcon, VideoIcon, XIcon } from "lucide-react";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { toast } from "sonner";

import { ItemPointerPicker } from "@/components/item-pointer-picker";
import { DropOutline, usePointerDrop, usePointerLabels } from "@/components/item-pointer-provider";
import { SelectionArea } from "@/components/selection-area";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { MAX_KEPT_POINTERS, type KeptChange } from "../../../../src/core/keptPointers.ts";
import { videoId } from "../../../../src/core/sceneSchema.ts";
import { api, type ItemDetail, type ItemPointer } from "../../api.ts";
import { messages, useMessages } from "../../i18n/index.ts";
import { ifMatchOf, itemStore, writeItem } from "../../lib/item-store.ts";
import { sendFailed } from "../../lib/notify.ts";
import { releaseFrame } from "../../lib/pointer-frames.ts";

export interface KeptProps {
  item: ItemDetail;
}

const sameId = (a: string, b: string) => a.normalize() === b.normalize();

function canAdd(item: ItemDetail, pointer: ItemPointer) {
  const t = messages();
  const { part, item: source } = pointer;
  const entries = item.kept ?? [];

  if (part) {
    releaseFrame(part.key);
    toast(t.kept.wholeOnly);
  } else if (sameId(videoId(source.id), item.id)) toast(t.pointers.self);
  else if (item.keptError !== undefined) toast.error(t.kept.error);
  else if (
    entries.length >= MAX_KEPT_POINTERS &&
    !entries.some((entry) => sameId(entry.pointer.item.id, source.id))
  )
    toast(t.kept.limit(MAX_KEPT_POINTERS));
  else return true;

  return false;
}

export function useKeptChange({ item }: KeptProps) {
  const { id } = item;

  return async (change: KeptChange) => {
    const store = itemStore(id, item);
    const latest = store.data ?? item;

    if (latest.doc.created !== item.doc.created || ("add" in change && !canAdd(latest, change.add)))
      return false;

    try {
      let match = ifMatchOf("add" in change ? latest : item, ["kept"]);

      const updated = await writeItem(id, {
        owns: ["kept"],
        send: () => api.changeKept(id, change, match),
        onStale: (fresh) => {
          if ("reset" in change || "relink" in change || fresh.keptError) return "notify";

          if ("remove" in change) {
            const entry = fresh.kept?.find(({ pointer }) => sameId(pointer.item.id, change.remove));

            if (!entry) return "drop";
            const seen = item.kept?.find(({ pointer }) => sameId(pointer.item.id, change.remove));

            if (entry.pointer.item.created !== seen?.pointer.item.created) return "notify";
          } else {
            const entry = fresh.kept?.find(({ pointer }) =>
              sameId(pointer.item.id, change.add.item.id),
            );

            if (entry && entry.pointer.item.created !== change.add.item.created) return "notify";
          }

          match = { ...match, kept: fresh.revisions.kept };

          return "retry";
        },
      });

      return !!updated;
    } catch (cause) {
      sendFailed(cause);

      return false;
    }
  };
}

export function KeptChips(
  props: KeptProps & { inputRef?: RefObject<HTMLTextAreaElement | null>; children?: ReactNode },
) {
  const { item, inputRef, children } = props;
  const chat = !!inputRef;
  const t = useMessages();
  const label = usePointerLabels();
  const entries = item.kept ?? [];

  const [picker, setPicker] = useState<{
    owner: string;
    ownerCreated?: string | undefined;
    from?: string;
    fromCreated?: string | undefined;
    revision?: string | undefined;
  }>();

  const list = useRef<HTMLUListElement>(null);
  const removing = useRef(new Set<string>());
  const change = useKeptChange(props);
  const error = item.keptError !== undefined;
  const add = (pointer: ItemPointer) => void change({ add: pointer });
  const target = usePointerDrop(videoId(item.id) === item.id && !error ? add : undefined);

  if (picker) {
    const { from } = picker;

    if (
      picker.owner !== item.id ||
      picker.ownerCreated !== item.doc.created ||
      error ||
      !entries.length
    )
      setPicker(undefined);
    else if (from !== undefined) {
      const entry = entries.find(({ pointer }) => sameId(pointer.item.id, from));

      if (
        !entry ||
        entry.pointer.item.created !== picker.fromCreated ||
        picker.revision !== item.revisions.kept
      )
        setPicker(undefined);
      else {
        const { state } = label(entry.pointer, entry.title);

        if ((state === "loading" ? entry.state : state) === "available") setPicker(undefined);
      }
    }
  }

  if (!target.drag && !error && !entries.length && (chat || !item.doc.sources.length)) return null;

  async function remove(pointer: ItemPointer, title: string, available: boolean) {
    const id = pointer.item.id;

    if (removing.current.has(id)) return;
    removing.current.add(id);
    const saved = await change({ remove: id });
    removing.current.delete(id);

    if (!saved) return;
    let undone = false;

    function undo() {
      if (undone) return;
      undone = true;
      add(pointer);
    }

    toast(t.kept.removed, {
      duration: 5000,
      description: title,
      ...(available && { action: { label: t.attachments.undo, onClick: undo } }),
    });
  }

  function pick(to: ItemPointer) {
    if (!picker) return;

    if (picker.from === undefined) return add(to);
    void change({ relink: { from: picker.from, to } });
  }

  return (
    <div {...target.props} data-drag={target.drag} className={cn("relative", chat && "mx-3 mt-2")}>
      <ul
        ref={list}
        tabIndex={-1}
        aria-label={chat ? t.kept.label : t.composer.sources.list}
        className={cn(
          "flex flex-wrap items-center gap-1.5 outline-none",
          target.drag && "min-h-10",
        )}
      >
        {chat && (
          <li className="text-xs text-muted-foreground" title={t.kept.tip}>
            {t.kept.label}
          </li>
        )}
        {children}
        {error && (
          <li className="flex flex-wrap items-center gap-1.5 text-xs">
            <SelectionArea role="alert" title={item.keptError} className="text-destructive">
              {t.kept.error}
            </SelectionArea>
            <Button
              variant="outline"
              size="xs"
              aria-label={t.kept.reset}
              onClick={() => void change({ reset: true })}
            >
              {t.kept.reset}
            </Button>
          </li>
        )}
        {entries.map((entry) => {
          const { pointer } = entry;
          const { title, state } = label(pointer, entry.title);
          const status = state === "loading" ? entry.state : state;
          const warning = status === "available" ? undefined : t.pointers[status];
          const canUndo = status === "available" && entry.state === "available";
          const id = pointer.item.id;

          return (
            <li key={id} className="flex max-w-full min-w-0 flex-wrap items-center gap-1">
              <Badge
                variant={warning ? "destructive" : "secondary"}
                pill
                className="h-6 max-w-full"
                title={title}
              >
                <VideoIcon data-icon="inline-start" />
                <span className="max-w-44 truncate">{title}</span>
                <Button
                  variant="ghost"
                  pill
                  size="icon-xs"
                  className="size-5"
                  data-icon="inline-end"
                  aria-label={t.composer.sources.remove(title)}
                  onClick={() => void remove(pointer, title, canUndo)}
                >
                  <XIcon />
                </Button>
              </Badge>
              {warning && (
                <>
                  <SelectionArea className="flex items-center gap-1 text-xs text-destructive">
                    <TriangleAlertIcon className="size-3" />
                    {warning}
                  </SelectionArea>
                  <Button
                    variant="soft"
                    pill
                    size="xs"
                    aria-label={`${t.kept.relink}: ${title}`}
                    onClick={() =>
                      setPicker({
                        owner: item.id,
                        ownerCreated: item.doc.created,
                        from: id,
                        fromCreated: pointer.item.created,
                        revision: item.revisions.kept,
                      })
                    }
                  >
                    {t.kept.relink}
                  </Button>
                </>
              )}
            </li>
          );
        })}
        {chat && entries.length > 0 && !error && (
          <li>
            <Button
              pill
              variant="ghost"
              size="icon-xs"
              aria-label={t.pointers.choose}
              title={t.pointers.choose}
              disabled={entries.length >= MAX_KEPT_POINTERS}
              onClick={() => setPicker({ owner: item.id, ownerCreated: item.doc.created })}
            >
              <PlusIcon />
            </Button>
          </li>
        )}
      </ul>
      <DropOutline drag={target.drag} label={t.kept.drop} />
      {entries.length > 0 && (
        <ItemPointerPicker
          open={!!picker}
          onOpenChange={(open) => {
            if (!open) setPicker(undefined);
          }}
          inputRef={inputRef ?? list}
          input={{
            ownerId: item.id,
            pointers: entries
              .filter(
                ({ pointer }) =>
                  picker?.from === undefined || !sameId(pointer.item.id, picker.from),
              )
              .map(({ pointer }) => pointer),
            onAdd: pick,
            onRemove: (id) => void change({ remove: id }),
          }}
        />
      )}
    </div>
  );
}
