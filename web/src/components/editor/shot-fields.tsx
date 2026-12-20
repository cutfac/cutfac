import { useId } from "react";

import { Textarea } from "@/components/ui/textarea";

import type { Messages } from "../../i18n/index.ts";
import type { Shot } from "../../lib/storyboard.ts";

const fields = ["visual", "line", "purpose"] as const;

export function ShotFields({
  shot,
  update,
  story,
  strip,
}: {
  shot: Pick<Shot, "visual" | "line" | "purpose">;
  update: (patch: Partial<Shot>) => void;
  story: Messages["story"];
  strip: Pick<Messages["strip"], "shotPicture" | "shotPictureHint">;
}) {
  const id = useId();

  return (
    <div className="grid gap-1">
      {fields.map((field) => {
        const picture = field === "visual";
        const label = picture ? strip.shotPicture : story[field];
        const hint = picture ? strip.shotPictureHint : undefined;
        const fieldId = `${id}-${field}`;
        const hintId = `${fieldId}-hint`;

        return (
          <div key={field} className="grid gap-0.5">
            <div className="flex items-baseline gap-2">
              <label htmlFor={fieldId} className="shrink-0">
                {label}
              </label>
              {hint !== undefined && (
                <span id={hintId} className="min-w-0 truncate text-muted-foreground">
                  {hint}
                </span>
              )}
            </div>
            <Textarea
              id={fieldId}
              className={picture ? "min-h-12" : "min-h-9"}
              rows={picture ? 2 : 1}
              value={shot[field]}
              aria-describedby={hint === undefined ? undefined : hintId}
              onChange={(e) => update({ [field]: e.target.value })}
            />
          </div>
        );
      })}
    </div>
  );
}
