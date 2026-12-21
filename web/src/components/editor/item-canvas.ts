import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef } from "react";

import type { ItemDetail } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import type { LiveRun } from "../../lib/run.ts";
import { useDetachedCanvas, type CanvasDetach } from "./canvas-window.tsx";
import {
  storyPageBlocked,
  useStoryPage,
  type CreativePage,
  type StoryPageLocks,
} from "./creative-page.ts";
import { openEditor, openOn, showing, type OpenEditor } from "./open-editor.ts";
import { pinPage } from "./pick-identity.ts";

export interface ItemCanvas {
  /** The planning page the canvas shows, in this window or its own. */
  readonly canvasPage: CreativePage | undefined;
  /** The planning page this window shows; none while the canvas has its own window. */
  readonly mainPage: CreativePage | undefined;
  readonly detach: CanvasDetach;
  readonly child: Window | undefined;
}

export function useItemCanvas(
  item: ItemDetail | undefined,
  run: LiveRun,
  locks: StoryPageLocks,
  reload: () => void,
  dirty = false,
): ItemCanvas {
  const session = useEditorSession();
  const t = useMessages().creative;
  const page = useStoryPage(item, run);
  const [pick] = useSessionField("storyPick");
  const title = page?.creative.plan?.title ?? page?.creative.outline?.title ?? t.ideas;

  const { child, open, dock } = useDetachedCanvas(title, () => session.set("storyPick", null));

  const detached = child !== undefined;
  const blocked = storyPageBlocked(locks);
  const canvasPage = detached || !blocked ? page : undefined;
  const gone = detached && !dirty && page === undefined;
  const live = useRef<OpenEditor>({ item, window: undefined, reload });

  // The latest request leads an implicit pick, so the editor's next one would take the canvas away.
  const implicit = detached && pick === undefined && page !== undefined;

  const pin = useEffectEvent(() => {
    if (page !== undefined) pinPage(session, page);
  });

  useLayoutEffect(() => {
    live.current = { item, window: child, reload };
  });

  useLayoutEffect(() => openEditor(session, live), [session]);

  useLayoutEffect(() => {
    if (item !== undefined) showing(session, item);
  }, [session, item]);

  useLayoutEffect(() => {
    if (implicit) pin();
  }, [implicit]);

  useEffect(() => {
    if (gone) dock();
  }, [gone, dock]);

  const current = useMemo(
    () => ({
      isDetached: () => openOn(session)?.window !== undefined,
      reveal: () => openOn(session)?.window?.focus(),
    }),
    [session],
  );

  return {
    canvasPage,
    mainPage: detached ? undefined : canvasPage,
    detach: { detached, isDetached: current.isDetached, open, dock, reveal: current.reveal },
    child,
  };
}
