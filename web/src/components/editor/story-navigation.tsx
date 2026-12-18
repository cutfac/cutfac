import { useReactFlow, useViewportStore } from "@xyflow/react";
import { HandIcon, MaximizeIcon, MinusIcon, MousePointer2Icon, PlusIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { useMessages } from "../../i18n/index.ts";
import { useStoryInteraction } from "./story-interaction.tsx";
import { overview as fit } from "./story-viewport.ts";

export function StoryNavigation() {
  const t = useMessages().story;
  const flow = useReactFlow();
  const { state, dispatch } = useStoryInteraction();
  const pan = state.matches({ ready: "panning" });
  const submitting = state.matches("submitting");
  const cancel = () => dispatch({ type: "cancel" });

  return (
    <div className="flex items-center gap-1">
      <Button
        size="icon-sm"
        variant={!pan ? "secondary" : "ghost"}
        aria-pressed={!pan}
        aria-label={t.select}
        title={t.select}
        disabled={submitting}
        onClick={cancel}
      >
        <MousePointer2Icon />
      </Button>
      <Button
        size="icon-sm"
        variant={pan ? "secondary" : "ghost"}
        aria-pressed={pan}
        aria-label={t.pan}
        title={t.pan}
        disabled={submitting}
        onClick={() => (pan ? cancel() : dispatch({ type: "pan" }))}
      >
        <HandIcon />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t.zoomOut}
        title={t.zoomOut}
        onClick={() => void flow.zoomOut()}
      >
        <MinusIcon />
      </Button>
      <Zoom />
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t.zoomIn}
        title={t.zoomIn}
        onClick={() => void flow.zoomIn()}
      >
        <PlusIcon />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t.fit}
        title={t.fit}
        onClick={() => void flow.fitView(fit)}
      >
        <MaximizeIcon />
      </Button>
    </div>
  );
}

function Zoom() {
  const zoom = useViewportStore((s) => s.transform[2]);

  return <span className="w-11 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>;
}
