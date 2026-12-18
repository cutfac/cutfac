import { ListIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

import { useMessages } from "../../i18n/index.ts";
import type { timeline } from "../../lib/storyboard.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";

export function StoryScript({
  beats,
  locked,
  choose,
}: {
  beats: ReturnType<typeof timeline>;
  locked: boolean;
  choose: (number: number) => void;
}) {
  const { state, dispatch } = useStoryInteraction();
  const list = state.matches({ ready: "script" });
  const { document } = useCanvasWindow();
  const t = useMessages().story;

  return (
    <Dialog
      open={list}
      onOpenChange={(open) => (open ? dispatch({ type: "script" }) : dispatch({ type: "cancel" }))}
    >
      <DialogTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t.all}
            title={t.all}
            disabled={locked}
          />
        }
      >
        <ListIcon />
      </DialogTrigger>
      {list && (
        <DialogContent
          container={document.body}
          className="max-h-[86dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl"
        >
          <DialogTitle>{t.all}</DialogTitle>
          <div className="overflow-auto">
            {beats.map(({ shot, start, end }, i) => (
              <button
                key={shot.id ?? i}
                className="grid w-full grid-cols-[6rem_1fr_1fr] gap-3 border-t py-3 text-left wrap-anywhere hover:bg-muted"
                onClick={() => {
                  choose(i + 1);
                }}
              >
                <span className="tabular-nums">
                  {start}–{end}
                  {t.seconds}
                </span>
                <span>{shot.line || "—"}</span>
                <span>{shot.visual}</span>
              </button>
            ))}
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
