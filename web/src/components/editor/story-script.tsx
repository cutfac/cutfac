import { ListIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

import { useMessages } from "../../i18n/index.ts";
import { cutTimeLabels, shotPlaces, usePlanFilm } from "../../lib/plan-time.ts";
import type { timeline } from "../../lib/storyboard.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import { usePlanning } from "./planning-context.ts";
import { useStoryInteraction } from "./story-interaction.tsx";

export function StoryScript({
  beats,
  locked,
  choose,
  why,
}: {
  beats: ReturnType<typeof timeline>;
  locked: boolean;
  why: string;
  choose: (number: number) => void;
}) {
  const { state, dispatch } = useStoryInteraction();
  const { page, item } = usePlanning()!;
  const list = state.matches({ ready: "script" });
  const { document } = useCanvasWindow();
  const t = useMessages().story;
  const comparing = state.matches({ ready: "comparing" });

  const shown =
    page.kind === "board" ? (comparing && page.edit ? page.edit.plan : page.plan) : undefined;

  const film = usePlanFilm(item, shown);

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
            <p className="mb-4 text-sm wrap-anywhere break-keep text-muted-foreground">{why}</p>
            {beats.map(({ shot, start, end }, i) => {
              const time = cutTimeLabels(shotPlaces(film, shot), start, end, t);

              return (
                <button
                  key={shot.id ?? i}
                  className="grid w-full grid-cols-[9rem_1fr] gap-3 border-t py-3 text-left wrap-anywhere hover:bg-muted sm:grid-cols-[10rem_1fr_2fr]"
                  onClick={() => {
                    choose(i + 1);
                  }}
                >
                  <span className="min-w-0 truncate tabular-nums" title={time.title}>
                    {time.label}
                  </span>
                  <span className="grid content-start gap-1">
                    {shot.line && <span className="font-medium">{shot.line}</span>}
                    {shot.purpose && (
                      <span className="text-sm text-muted-foreground">{shot.purpose}</span>
                    )}
                  </span>
                  <span className="col-span-full sm:col-auto">{shot.visual}</span>
                </button>
              );
            })}
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
