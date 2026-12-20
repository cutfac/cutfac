import { Option } from "effect";
import { TriangleAlertIcon, VideoIcon } from "lucide-react";
import type { ReactNode } from "react";

import { usePointerLabels } from "@/components/item-pointer-provider";
import { Badge } from "@/components/ui/badge";

import type { ItemPointer, PointerObservation } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { FileChip } from "./attachments.tsx";

export function PointerChips({
  pointers,
  seen,
  onRemove,
}: {
  pointers: ReadonlyArray<ItemPointer>;
  seen?: ReadonlyArray<PointerObservation>;
  onRemove?: (id: string) => void;
}): ReactNode {
  const t = useMessages();
  const label = usePointerLabels();

  if (!pointers.length) return null;

  return (
    <ul className="flex min-w-0 flex-wrap gap-1.5">
      {pointers.map((pointer) => {
        const { id } = pointer.item;

        const { title, status, state } = label(
          pointer,
          seen?.find((entry) => entry.id === id)?.title,
        );

        const warning = state === "missing" || state === "replaced" ? t.pointers[state] : undefined;
        const value = Option.getOrUndefined(status);
        const badge = value === "done" || value === "archived" ? t.status[value] : undefined;

        return (
          <FileChip
            key={id}
            icon={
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
              </>
            }
            label={title}
            title={[title, id, warning ?? badge].filter(Boolean).join(" · ")}
            onDetach={onRemove && (() => onRemove(id))}
          />
        );
      })}
    </ul>
  );
}
