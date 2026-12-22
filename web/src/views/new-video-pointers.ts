import { useEffect, useRef, useState } from "react";

import type { ItemPointer } from "../api.ts";
import { pointerKey } from "../lib/item-pointer.ts";
import { heldDraft } from "../lib/newVideo.ts";
import { addPointers } from "../lib/pointer-draft.ts";
import { releaseParts } from "../lib/pointer-frames.ts";

/** Who lets go of the parts' frames: the draft, its first request on the way, or the made video. */
type FrameOwner = "draft" | "request" | "video";

/**
 * The videos and parts a New video's first request takes. A part that doesn't fit lets go of its
 * frame at once. The rest let go of theirs when the page is left without them going to a video,
 * whether it is left before the request or while one that then fails to make the video is on its way.
 */
export function useNewVideoPointers() {
  const [pointers, setPointers] = useState<ReadonlyArray<ItemPointer>>(
    () => heldDraft().pointers ?? [],
  );

  const latest = useRef(pointers);
  const owner = useRef<FrameOwner>("draft");
  const mounted = useRef(false);

  const [edit] = useState(() => {
    const keep = (next: ReadonlyArray<ItemPointer>) => {
      latest.current = next;
      setPointers(next);
    };

    return {
      attach(added: ReadonlyArray<ItemPointer>) {
        const next = addPointers(latest.current, added);

        releaseParts(added, next);
        keep(next);
      },
      remove: (key: string) =>
        keep(latest.current.filter((pointer) => pointerKey(pointer) !== key)),
      async sendPointers(
        start: (taken: ReadonlyArray<ItemPointer>) => Promise<boolean | void>,
      ): Promise<boolean> {
        owner.current = "request";

        try {
          const opened = await start(latest.current);

          if (opened === false) return false;
          owner.current = "video";

          return true;
        } finally {
          if (owner.current === "request") {
            owner.current = "draft";

            if (!mounted.current) releaseParts(latest.current);
          }
        }
      },
    };
  });

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;

      // StrictMode mounts again right after this cleanup; only leaving the page drops the draft.
      queueMicrotask(() => {
        if (!mounted.current && owner.current === "draft") releaseParts(latest.current);
      });
    };
  }, []);

  return { pointers, ...edit };
}
