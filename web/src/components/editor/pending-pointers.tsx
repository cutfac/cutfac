import { VideoIcon, XIcon } from "lucide-react";

import {
  attachPointer,
  usePointerDrop,
  usePointerLabels,
} from "@/components/item-pointer-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { videoId } from "../../../../src/core/sceneSchema.ts";
import { useMessages } from "../../i18n/index.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { pointerKey, pointerName } from "../../lib/item-pointer.ts";
import { addDraftPointer, removeDraftPointer, requestPointers } from "../../lib/pointer-draft.ts";
import { releaseFrame } from "../../lib/pointer-frames.ts";

export function usePendingPointerDrop(ownerId: string, enabled: boolean) {
  const session = useEditorSession();

  const remove = (key: string) =>
    session.set("pointers", (attached) => removeDraftPointer(attached, key));

  return usePointerDrop(
    enabled && videoId(ownerId) === ownerId
      ? (pointer) =>
          attachPointer(
            {
              ownerId,
              pointers: requestPointers(session.get("pointers")),
              onAdd: (next) =>
                session.set("pointers", (attached) =>
                  addDraftPointer(attached, next, crypto.randomUUID()),
                ),
              onRemove: remove,
            },
            pointer,
          )
      : undefined,
  );
}

/**
 * The other videos the next request takes along, each one named and taken off where it is, so a
 * video dropped on the canvas is seen and can be let go of even with nothing selected. They stay
 * on one scrolling line: the prompt they sit in floats over a clipped canvas, so a row of long
 * names must not grow it off the screen.
 */
export function PendingPointers({ className }: { className?: string }) {
  const t = useMessages();
  const [draft, setDraft] = useSessionField("pointers");
  const label = usePointerLabels();

  if (draft.length === 0) return null;

  return (
    <ul
      className={cn(
        "flex min-w-0 items-center gap-1 overflow-x-auto px-3 pt-2 whitespace-nowrap",
        className,
      )}
    >
      {draft.map(({ pointer }) => {
        const key = pointerKey(pointer);
        const name = pointerName(pointer, label(pointer).title, t);

        return (
          <li key={key} className="min-w-0 shrink-0">
            <Badge variant="secondary" pill className="h-6 max-w-64" title={name}>
              <VideoIcon />
              <span className="truncate">{name}</span>
              <Button
                variant="ghost"
                pill
                size="icon-xs"
                className="size-5"
                data-icon="inline-end"
                aria-label={t.attachments.detach(name)}
                onClick={() => {
                  setDraft((attached) => removeDraftPointer(attached, key));
                  releaseFrame(key);
                }}
              >
                <XIcon />
              </Button>
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}
