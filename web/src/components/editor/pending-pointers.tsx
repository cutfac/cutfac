import { VideoIcon } from "lucide-react";

import { usePointerLabels } from "@/components/item-pointer-provider";

import { useMessages } from "../../i18n/index.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { pointerName } from "../../lib/item-pointer.ts";

/** The other videos the next request takes along, shown where it is written so none goes unseen. */
export function PendingPointers() {
  const t = useMessages();
  const [draft] = useSessionField("pointers");
  const label = usePointerLabels();

  if (draft.length === 0) return null;

  return (
    <p className="truncate px-3.5 pt-2 text-xs text-muted-foreground">
      <VideoIcon className="mr-1 inline size-3" />
      {draft
        .map(({ pointer }) => pointerName(pointer, label(pointer).title, t.target.boxAt))
        .join(", ")}
    </p>
  );
}
