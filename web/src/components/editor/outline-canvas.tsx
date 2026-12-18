import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

import { useMessages } from "../../i18n/index.ts";
import { validOutline, type Outline } from "../../lib/creative.ts";
import { CanvasExit } from "./canvas-window.tsx";
import { Sketch } from "./sketch.tsx";

export default function OutlineCanvas({
  outline,
  change,
  disabled,
  board,
  make,
  close,
}: {
  outline: Outline;
  change: (next: Outline) => void;
  disabled: boolean;
  board: () => void;
  make: () => void;
  close: () => void;
}) {
  const { creative: t } = useMessages();
  const valid = validOutline(outline);

  return (
    <section aria-label={t.outline} className="flex min-h-0 flex-1 flex-col gap-3">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-medium">{t.outline}</h2>
        <Button size="sm" variant="outline" disabled={disabled || !valid} onClick={make}>
          {t.make}
        </Button>
        <Button size="sm" disabled={disabled || !valid} onClick={board}>
          {t.toBoard}
        </Button>
        <CanvasExit close={close} />
      </header>
      <div className="@container min-h-0 flex-1 overflow-y-auto rounded-3xl border bg-muted/30 p-4">
        <div className="mx-auto grid max-w-4xl gap-3 @xl:grid-cols-2">
          <div className="grid items-center gap-2 rounded-2xl bg-card p-4 @xl:col-span-2 @xl:grid-cols-[1fr_auto]">
            <div className="grid gap-2">
              <Input
                aria-label={t.title}
                value={outline.title}
                onChange={(e) => change({ ...outline, title: e.target.value })}
              />
              <label className="grid gap-1 text-xs text-muted-foreground">
                {t.hook}
                <Textarea
                  value={outline.hook}
                  onChange={(e) => change({ ...outline, hook: e.target.value })}
                />
              </label>
            </div>
            <Sketch path={outline.drawing} title={outline.look} className="w-48 max-w-full" />
          </div>
          {(["story", "script", "cast", "look", "sound"] as const).map((field) => (
            <label
              key={field}
              className={
                field === "script"
                  ? "grid content-start gap-2 rounded-2xl bg-card p-4 @xl:row-span-4"
                  : "grid content-start gap-2 rounded-2xl bg-card p-4"
              }
            >
              <span className="text-sm font-medium">{t[field]}</span>
              <Textarea
                className={field === "script" ? "min-h-64" : "min-h-20"}
                rows={field === "script" ? 9 : 2}
                value={outline[field] ?? ""}
                onChange={(e) => change({ ...outline, [field]: e.target.value })}
              />
            </label>
          ))}
        </div>
      </div>
      <p className="text-center text-xs text-muted-foreground">
        {valid ? t.planHint : t.incomplete}
      </p>
    </section>
  );
}
