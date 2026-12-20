import { VideoIcon } from "lucide-react";

import { usePointerLabels } from "@/components/item-pointer-provider";
import { InputGroupAddon } from "@/components/ui/input-group";

import { useSessionField } from "../../lib/editor-session.ts";

/** The other videos the next request takes along, shown where it is written so none goes unseen. */
export function PendingPointers() {
  const [draft] = useSessionField("pointers");
  const label = usePointerLabels();

  if (draft.length === 0) return null;

  return (
    <InputGroupAddon align="block-start">
      <VideoIcon />
      <span className="truncate">
        {draft.map(({ pointer }) => label(pointer).title).join(" · ")}
      </span>
    </InputGroupAddon>
  );
}
