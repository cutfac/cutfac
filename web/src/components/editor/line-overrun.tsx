import { Option } from "effect";
import { TimerIcon } from "lucide-react";

import { lineOverrun } from "../../../../src/core/lineTiming.ts";
import { useMessages } from "../../i18n/index.ts";
import type { Shot } from "../../lib/storyboard.ts";

export function LineOverrun({ shot }: { shot: Shot }) {
  const t = useMessages().story;
  const needs = lineOverrun(shot.line, shot.seconds);

  if (Option.isNone(needs)) return null;
  const label = t.lineOverrun(Math.round(shot.seconds * 10) / 10, needs.value);

  return (
    <span
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the inline timer has no image source
      role="img"
      aria-label={label}
      title={label}
      className="shrink-0 text-muted-foreground"
    >
      <TimerIcon className="size-3" aria-hidden />
    </span>
  );
}
