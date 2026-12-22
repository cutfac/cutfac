import { useMachine } from "@xstate/react";
import { Option } from "effect";
import {
  createContext,
  use,
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import {
  keepPrompt,
  sameDrafts,
  selectionDraftKey,
  storyMachine,
  type StorySend,
  type StoryState,
} from "../../lib/story-machine.ts";
import type { StoryTarget } from "../../lib/storyboard.ts";
import { filterCanvasIds } from "./canvas-data.ts";
import { followSelection } from "./figures/figure-targets.ts";
import { usePlanning } from "./planning-context.ts";

interface Interaction {
  state: StoryState;
  dispatch: StorySend;
  framedSelection?: RefObject<StoryTarget | undefined>;
}

const StoryInteraction = createContext<Interaction | undefined>(undefined);

const emptyDrafts = new Map<string, string>();

export function StoryProvider({ children }: { children: ReactNode }) {
  const session = useEditorSession();
  const { page, canvas } = usePlanning()!;
  const key = page.key;
  const [savedDrafts] = useState(() => session.get("storyPromptDrafts").get(key));

  const [state, send, actor] = useMachine(storyMachine, {
    input: savedDrafts && { drafts: savedDrafts, waitingKey: session.waitingKeys.get(key) },
  });

  const [jump, setJump] = useSessionField("storyJump");
  const framedSelection = useRef<StoryTarget | undefined>(undefined);
  const { selection, items, text } = state.context;
  const plan = page.kind === "board" ? page.plan : undefined;
  const asking = state.matches({ ready: "asking" });

  // updateShot writes the session draft before the provider renders the new plan.
  const resolve = useCallback(
    (target: StoryTarget) =>
      plan
        ? followSelection(plan, target, session.get("storyDrafts").get(key))
        : Option.some(target),
    [key, plan, session],
  );

  const dispatch = useCallback<StorySend>(
    (event) => {
      if (event.type !== "select" || !event.target) return send(event);
      const resolved = resolve(event.target);

      if (Option.isNone(resolved)) return send({ type: "lost", fromKey: event.fromKey });
      send({ ...event, target: resolved.value });
    },
    [send, resolve],
  );

  const restore = useEffectEvent(() => {
    const saved = session.get("storyRequests").get(key);

    if (saved)
      dispatch({ type: "select", ...saved, fromKey: selectionDraftKey(saved.target, saved.items) });
  });

  useLayoutEffect(() => {
    let known = savedDrafts;
    let previous = actor.getSnapshot();

    const sync = () => {
      const current = session.get("storyPromptDrafts").get(key);

      if (current === known) return;
      known = current;
      const next = current ?? emptyDrafts;

      if (!sameDrafts(actor.getSnapshot().context.drafts, next))
        send({ type: "syncDrafts", drafts: next });
    };

    const unsubscribe = session.subscribe(sync);
    sync();

    const updates = actor.subscribe((snapshot) => {
      if (snapshot === previous || snapshot.matches("submitting")) return;
      const changed = previous.context.drafts !== snapshot.context.drafts;
      previous = snapshot;
      const { selection: target, items: selected, text: body, drafts } = snapshot.context;
      const { waitingKey } = snapshot.context;

      if (waitingKey && drafts.has(waitingKey)) session.waitingKeys.set(key, waitingKey);
      else session.waitingKeys.delete(key);

      if (snapshot.matches({ ready: "lost" })) return;

      if (!target && selected.length === 0) session.rememberRequest(key);
      else if (snapshot.matches({ ready: "asking" }))
        session.rememberRequest(
          key,
          keepPrompt(body) ? { text: body, ...(target && { target }), items: selected } : undefined,
        );

      if (changed) session.rememberPromptDrafts(key, drafts);
    });

    restore();

    return () => {
      unsubscribe();
      updates.unsubscribe();
    };
  }, [actor, session, key, savedDrafts, send]);

  useLayoutEffect(() => {
    if (jump === undefined) return;
    setJump(undefined);

    if (page.kind === "board" && key === jump.version) {
      dispatch({ type: "select", target: jump.target, items: [] });
      framedSelection.current = jump.preserveFraming
        ? actor.getSnapshot().context.selection
        : undefined;
    }
  }, [jump, page.kind, key, setJump, dispatch, actor]);

  useLayoutEffect(() => {
    if (!asking || !selection) return;
    const adjusted = resolve(selection);

    if (Option.isNone(adjusted)) {
      send({ type: "lost" });

      return;
    }

    if (selection.figures && !adjusted.value.figures) send({ type: "cancel" });
    else if (adjusted.value !== selection)
      send({ type: "select", target: adjusted.value, ...(text && { text }) });
  }, [asking, resolve, selection, text, send]);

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

  const interact = useCallback<StorySend>(
    (event) => {
      if (event.type === "select" || event.type === "cancel") {
        session.navigation.pick();
        framedSelection.current = undefined;
      }

      dispatch(event);
    },
    [dispatch, session],
  );

  return (
    <StoryInteraction value={{ state, dispatch: interact, framedSelection }}>
      {children}
    </StoryInteraction>
  );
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
