import { createContext, type ReactNode, type RefObject } from "react";

import { videoId } from "../../../../src/core/sceneSchema.ts";
import type { ItemPointer } from "../../api.ts";
import { useKeptChange, KeptChips, type KeptProps } from "./kept-chips.tsx";

export const PinDraft = createContext<((pointer: ItemPointer) => void) | null>(null);

export function KeptRow({
  item,
  onItem,
  inputRef,
  onPinned,
  children,
}: KeptProps & {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onPinned: (pointer: ItemPointer) => void;
  children: ReactNode;
}) {
  const change = useKeptChange({ item, onItem });

  if (videoId(item.id) !== item.id) return children;

  async function pin(pointer: ItemPointer) {
    if (await change({ add: pointer })) onPinned(pointer);
  }

  return (
    <div className="min-w-0 shrink-0">
      <KeptChips inputRef={inputRef} item={item} onItem={onItem} />
      <PinDraft value={pin}>{children}</PinDraft>
    </div>
  );
}
