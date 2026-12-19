import { useMachine } from "@xstate/react";
import { Option } from "effect";
import { createContext, use, useLayoutEffect, useState, type ReactNode } from "react";

import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { storyMachine, type StorySend, type StoryState } from "../../lib/story-machine.ts";
import { followShots } from "../../lib/storyboard.ts";
import { filterCanvasIds } from "./canvas-data.ts";
import { usePlanning } from "./planning-context.ts";

interface Interaction {
  state: StoryState;
  dispatch: StorySend;
}

const StoryInteraction = createContext<Interaction | undefined>(undefined);

export function StoryProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useMachine(storyMachine);
  const session = useEditorSession();
  const { page, canvas } = usePlanning()!;
  const key = page.key;
  const [saved] = useState(() => session.get("storyRequests").get(key));
  const [jump, setJump] = useSessionField("storyJump");
  const { selection, items, text } = state.context;
  const shots = page.kind === "board" ? page.plan.shots : undefined;
  const asking = state.matches({ ready: "asking" });

  useLayoutEffect(() => {
    if (saved) dispatch({ type: "select", ...saved });
  }, [dispatch, saved]);

  useLayoutEffect(() => {
    if (jump === undefined) return;
    setJump(undefined);

    if (page.kind === "board" && key === jump.version)
      dispatch({ type: "select", target: jump.target, items: [] });
  }, [jump, page.kind, key, setJump, dispatch]);

  useLayoutEffect(() => {
    if (!asking || !shots || !selection) return;
    const adjusted = followShots(shots, selection);

    if (Option.isNone(adjusted)) {
      dispatch({ type: "lost" });

      return;
    }

    if (adjusted.value !== selection) {
      dispatch({ type: "select", target: adjusted.value, ...(text && { text }) });

      return;
    }

    session.rememberRequest(key, text.trim() ? { target: selection, text } : undefined);
  }, [session, key, asking, shots, selection, text, dispatch]);

  useLayoutEffect(() => {
    if (items.length === 0) return;
    const remaining = filterCanvasIds(canvas.items, items);

    if (remaining.length === items.length) return;

    if (remaining.length === 0 && selection === undefined) {
      dispatch({ type: "cancel" });

      return;
    }

    if (selection !== undefined)
      dispatch({
        type: "select",
        target: selection,
        items: remaining,
        ...(text && { text }),
      });
    else dispatch({ type: "select", items: remaining, ...(text && { text }) });
  }, [canvas.items, items, selection, text, dispatch]);

  useLayoutEffect(() => {
    if (!selection) session.rememberRequest(key);
  }, [selection, key, session]);

  return <StoryInteraction value={{ state, dispatch }}>{children}</StoryInteraction>;
}

export function useStoryInteraction() {
  return use(StoryInteraction)!;
}

export function useSelectedShots() {
  const interaction = use(StoryInteraction);

  if (!interaction) return;

  const { state, dispatch } = interaction;
  const { selection, text } = state.context;

  if (selection && (state.matches({ ready: "asking" }) || state.matches("submitting")))
    return { selection, text, dispatch, pending: state.matches("submitting") };
}
