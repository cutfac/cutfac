import { useReactFlow, useViewportStore, type Rect } from "@xyflow/react";
import { FocusIcon, MaximizeIcon, MinusIcon, PlusIcon, ZoomInIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { isFigure } from "../../../../src/core/canvasFigure.ts";
import { useMessages } from "../../i18n/index.ts";
import { SHIFT_KEY } from "../../lib/edit-commands.ts";
import { canvasBounds } from "./canvas-board.ts";
import type { CanvasFlowNode } from "./canvas-nodes.ts";
import { canvasTargets, figureBoxes } from "./figures/figure-targets.ts";
import { usePlanning } from "./planning-context.ts";
import { CanvasMenuContent } from "./planning-version-menu.tsx";
import { overview, overviewViewport } from "./story-viewport.ts";

export function useCanvasZoom(bounds: Rect, previewing: boolean) {
  const { story, canvasTools } = useMessages();
  const { canvas } = usePlanning()!;
  const flow = useReactFlow<CanvasFlowNode>();
  const width = useViewportStore((state) => state.width);
  const height = useViewportStore((state) => state.height);
  const fit = { ...overview, padding: { x: 24, top: 24, bottom: 72 } };
  const common = { group: "view", disabled: previewing } as const;

  function fitAll() {
    const nodes = flow.getNodes();
    const figures = figureBoxes(canvas.items.filter(isFigure), canvasTargets(nodes));
    const all = canvasBounds(figures, flow.getNodesBounds(nodes));

    if (all.width && all.height && width && height)
      void flow.setViewport(overviewViewport(all, width, height, fit.padding));
  }

  function fitSelection() {
    if (bounds.width > 0 && bounds.height > 0) {
      void flow.fitBounds(bounds, { padding: { x: 24, top: 64, bottom: 160 } });

      return;
    }

    const working = flow.getNodes().find((node) => node.type === "row" && node.data.working);

    if (working) void flow.fitView({ ...fit, nodes: [working] });
    else fitAll();
  }

  return {
    zoomIn: {
      ...common,
      id: "zoomIn",
      label: story.zoomIn,
      keys: "+",
      icon: PlusIcon,
      run: () => void flow.zoomIn(),
    },
    zoomOut: {
      ...common,
      id: "zoomOut",
      label: story.zoomOut,
      keys: "−",
      icon: MinusIcon,
      run: () => void flow.zoomOut(),
    },
    zoom100: {
      ...common,
      id: "zoom100",
      label: "100%",
      keys: `${SHIFT_KEY}0`,
      icon: ZoomInIcon,
      run: () => void flow.zoomTo(1),
    },
    fit: {
      ...common,
      id: "fit",
      label: story.fit,
      keys: `${SHIFT_KEY}1`,
      icon: MaximizeIcon,
      run: fitAll,
    },
    fitSelection: {
      ...common,
      id: "fitSelection",
      label: canvasTools.fitSelection,
      keys: `${SHIFT_KEY}2`,
      icon: FocusIcon,
      run: fitSelection,
    },
  };
}

export function ZoomMenu({ actions }: { actions: ReturnType<typeof useCanvasZoom> }) {
  const t = useMessages().canvasTools;
  const zoom = useViewportStore((s) => s.transform[2]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        title={t.zoom}
        render={<Button size="sm" variant="quiet" className="min-w-14" />}
      >
        <span className="tabular-nums">{Math.round(zoom * 100)}%</span>
      </DropdownMenuTrigger>
      <CanvasMenuContent>
        {Object.values(actions).map(({ id, icon: Icon, label, keys, run }) => (
          <DropdownMenuItem key={id} onClick={run}>
            <Icon />
            {label}
            <DropdownMenuShortcut>{keys}</DropdownMenuShortcut>
          </DropdownMenuItem>
        ))}
      </CanvasMenuContent>
    </DropdownMenu>
  );
}
