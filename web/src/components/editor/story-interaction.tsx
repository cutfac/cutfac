import { useMachine } from "@xstate/react";
import { createContext, use, type ReactNode } from "react";

import { storyMachine, type StorySend, type StoryState } from "../../lib/story-machine.ts";

interface Interaction {
  state: StoryState;
  dispatch: StorySend;
}

const StoryInteraction = createContext<Interaction | undefined>(undefined);

export function StoryProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useMachine(storyMachine);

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
