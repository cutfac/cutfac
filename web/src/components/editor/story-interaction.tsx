import { useMachine } from "@xstate/react";
import { Equal, Option } from "effect";
import {
  createContext,
  use,
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { selectionIds } from "../../lib/desktop-control-state.ts";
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
import { crossRowSelection } from "./mix-row.ts";
import { usePlanning } from "./planning-context.ts";

export interface SelectionNavigation {
  readonly id: number;
  readonly kind: "preserve" | "jump";
  readonly selection: StoryTarget;
  readonly framed: boolean;
  readonly panned: boolean;
}

type SelectEvent = Extract<Parameters<StorySend>[0], { type: "select" }>;

interface Interaction {
  state: StoryState;
  dispatch: StorySend;
  navigation?: SelectionNavigation | undefined;
  consumeNavigation?: (id: number, step: "framed" | "panned") => void;
  jumpSelect?: (event: SelectEvent) => void;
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
  const [navigation, setNavigation] = useState<SelectionNavigation | undefined>(undefined);
  const navId = useRef(0);
  const { selection, items, text, cuts } = state.context;
  const plan = page.kind === "board" ? page.plan : undefined;
  const asking = state.matches({ ready: "asking" });
  const selecting = asking || state.matches({ ready: "marking" }) || state.matches("submitting");

  useLayoutEffect(() => {
    const shots = selection?.shotIds ?? selection?.selected.map((n) => plan?.shots[n - 1]?.id);

    const cutIds = selecting
      ? selectionIds([...(shots ?? []), ...cuts.map((cut) => cut.shotId)])
      : undefined;

    const itemIds = selecting ? selectionIds(items) : undefined;

    const next =
      cutIds || itemIds
        ? { ...(cutIds && { cuts: cutIds }), ...(itemIds && { items: itemIds }) }
        : undefined;

    if (!Equal.equals(session.get("storySelection"), next)) session.set("storySelection", next);
  }, [session, selecting, selection, plan, cuts, items]);

  useLayoutEffect(
    () => () => {
      if (session.get("storySelection") !== undefined) session.set("storySelection", undefined);
    },
    [session],
  );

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

  const selectWithNavigation = useCallback(
    (event: SelectEvent, kind?: "preserve" | "jump") => {
      if (!event.target) {
        setNavigation(undefined);
        send(event);

        return;
      }

      const resolved = resolve(event.target);

      if (Option.isNone(resolved)) {
        setNavigation(undefined);
        send({ type: "lost", fromKey: event.fromKey });

        return;
      }

      send({ ...event, target: resolved.value });

      if (kind === undefined) setNavigation(undefined);
      else {
        navId.current += 1;
        setNavigation({
          id: navId.current,
          kind,
          selection: resolved.value,
          framed: kind === "preserve",
          panned: kind === "preserve",
        });
      }
    },
    [resolve, send],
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
      // oxlint-disable-next-line react/set-state-in-effect, react-compiler/set-state-in-effect -- the jump is an external session request that starts the selection
      selectWithNavigation(
        { type: "select", target: jump.target, items: [] },
        jump.preserveFraming ? "preserve" : "jump",
      );
    }
  }, [jump, page.kind, key, setJump, selectWithNavigation]);

  useLayoutEffect(() => {
    if (!asking || !selection) return;
    const adjusted = resolve(selection);

    if (Option.isNone(adjusted)) {
      send({ type: "lost" });

      return;
    }

    if (selection.figures && !adjusted.value.figures) send({ type: "cancel" });
    else if (adjusted.value !== selection) {
      // oxlint-disable-next-line react/set-state-in-effect, react-compiler/set-state-in-effect -- keep the active navigation attached when selection normalization changes its target object
      setNavigation((current) =>
        current && current.selection === selection
          ? { ...current, selection: adjusted.value }
          : current,
      );
      send({ type: "select", target: adjusted.value, ...(text && { text }) });
    }
  }, [asking, resolve, selection, text, send]);

  useLayoutEffect(() => {
    if (!asking || !cuts.length) return;
    const next = crossRowSelection(cuts, canvas, page);

    if (Option.isNone(next)) return send({ type: "cancel" });
    const pick = next.value;

    if (
      !pick.cuts ||
      pick.cuts.length !== cuts.length ||
      pick.cuts.some(
        (cut, i) =>
          cut.rowId !== cuts[i]?.rowId ||
          cut.number !== cuts[i]?.number ||
          cut.shotId !== cuts[i]?.shotId,
      )
    )
      send({ type: "select", ...pick });
  }, [asking, cuts, canvas, page, send]);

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

  const consumeNavigation = useCallback((id: number, step: "framed" | "panned") => {
    setNavigation((current) =>
      current && current.id === id ? { ...current, [step]: true } : current,
    );
  }, []);

  const interact = useCallback<StorySend>(
    (event) => {
      if (event.type === "select") {
        session.navigation.pick();
        selectWithNavigation(event);
      } else if (event.type === "cancel") {
        session.navigation.pick();
        setNavigation(undefined);
        send(event);
      } else send(event);
    },
    [selectWithNavigation, session, send],
  );

  const jumpSelect = useCallback<NonNullable<Interaction["jumpSelect"]>>(
    (event) => {
      session.navigation.pick();
      selectWithNavigation(event, "jump");
    },
    [selectWithNavigation, session],
  );

  return (
    <StoryInteraction
      value={{ state, dispatch: interact, navigation, consumeNavigation, jumpSelect }}
    >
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
