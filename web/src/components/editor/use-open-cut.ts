import { Option } from "effect";

import type { ItemDetail } from "../../api.ts";
import { selectedCutCanvasOpen } from "../../lib/cut-canvas.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import type { Target } from "../../lib/target.ts";
import { useCanvasDetach } from "./canvas-window.tsx";

/**
 * Opens the selected cut on the planning canvas that made the film, with its shots selected there.
 * Offered only while no edit, preview, history, caption or merge preview locks the editor.
 */
export function useOpenCutOnCanvas(
  item: ItemDetail,
  target: Target,
  blocked: boolean,
): Option.Option<() => void> {
  const [history] = useSessionField("history");
  const [caption] = useSessionField("caption");
  const [mergeFilm] = useSessionField("mergeFilm");
  const [, setPick] = useSessionField("storyPick");
  const [, setJump] = useSessionField("storyJump");
  const detach = useCanvasDetach();

  const open = selectedCutCanvasOpen(item, target, {
    blocked,
    history,
    caption: !!caption,
    merging: mergeFilm !== undefined,
  });

  return Option.map(open, ({ pick, jump }) => () => {
    setPick(pick);
    setJump(jump);
    detach?.reveal();
  });
}
