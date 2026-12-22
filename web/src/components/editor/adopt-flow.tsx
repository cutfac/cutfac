import { Option, Schema } from "effect";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import type { Composition } from "../../../../src/core/composition.ts";
import type { PlanVersion } from "../../../../src/core/planning.ts";
import { Concept } from "../../../../src/core/storyboard.ts";
import type { ItemDetail } from "../../api.ts";
import { previewAdoption } from "../../api/adoption.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  adoptEntry,
  closeAdopt,
  requestAdopt as requestStoredAdopt,
  selectAdoptShots,
  setAdoptApplying,
  type AdoptRequest,
  type AdoptState,
} from "../../lib/adopt-store.ts";
import { ADOPTION_CONFLICT, adoptEstimate, rowChangedCuts, runningAdopt } from "../../lib/adopt.ts";
import { productionLineage } from "../../lib/cut-lineage.ts";
import { useEditorSession, type EditorSession } from "../../lib/editor-session.ts";
import { errorText, sendFailed } from "../../lib/notify.ts";
import { AdoptDialog, adoptChoices } from "./adopt-dialog.tsx";
import { rowPlan } from "./canvas-data.ts";
import { useComposition } from "./composition.tsx";
import type { CreativePage } from "./creative-page.ts";
import { PlanningContext, usePlanning } from "./planning-context.ts";
import type { usePlanningController } from "./planning-controller.tsx";

export { clearAdopt, trimPromptAdopt } from "../../lib/adopt-store.ts";

export function requestAdopt(itemId: string, request: AdoptRequest) {
  requestStoredAdopt(itemId, request, previewAdoption, sendFailed);
}

export function useAdoptFlow(itemId: string): AdoptState | undefined {
  const entry = adoptEntry(itemId);

  return useSyncExternalStore(entry.subscribe, entry.snapshot);
}

const samePlan = Schema.toEquivalence(Concept);

export function AdoptDialogHost() {
  const planning = usePlanning()!;
  const session = useEditorSession();
  const { item, adopt, page } = planning;
  const state = useAdoptFlow(item.id);
  const t = useMessages().adopt;
  const viewed = page.kind === "board" ? page.version?.id : undefined;
  const running = state === undefined ? Option.none() : runningAdopt(item.doc.feedback, state.base);

  useEffect(() => {
    if (state !== undefined && Option.isSome(running)) closeAdopt(item.id);
  }, [item.id, running, state]);

  const current =
    state === undefined
      ? undefined
      : page.kind === "board" && page.version?.id === state.base
        ? page.plan
        : (session.get("storyDrafts").get(state.base) ?? rowPlan(page.book, state.base));

  if (state === undefined || state.preview === undefined) return null;

  if (state.base !== viewed) return null;

  if (current === undefined || !samePlan(state.plan, current)) return null;

  if (Option.isSome(running)) return null;
  const { key, preview, plan, applying, shots, selected, loading } = state;
  const choices = adoptChoices(plan, shots);
  const minutes = Option.getOrUndefined(adoptEstimate(item.doc.feedback));

  async function apply() {
    if (planning.applyDisabled || applying || loading || selected.length === 0) return;

    if (current === undefined || !samePlan(plan, current)) {
      closeAdopt(item.id);

      return;
    }

    setAdoptApplying(item.id, key, true);

    try {
      const sent = await adopt(selected, preview.revision);

      if (sent) closeAdopt(item.id);
    } catch (cause) {
      closeAdopt(item.id);
      sendFailed(errorText(cause) === ADOPTION_CONFLICT ? new Error(t.stale) : cause);
    } finally {
      setAdoptApplying(item.id, key, false);
    }
  }

  function toggle(shot: string, checked: boolean) {
    const next = checked ? [...selected, shot] : selected.filter((chosen) => chosen !== shot);

    selectAdoptShots(item.id, key, next);
  }

  return (
    <AdoptDialog
      choices={choices}
      selected={selected}
      preview={preview}
      loading={loading}
      minutes={minutes}
      applying={applying}
      disabled={planning.applyDisabled}
      onToggle={toggle}
      onApply={() => void apply()}
      onClose={() => closeAdopt(item.id)}
    />
  );
}

const EMPTY: readonly string[] = [];

export const noRowChanges: (version: string) => readonly string[] = () => EMPTY;

export const noAdoptRow: (version: string) => void = () => {};

const BoardFilm = createContext<Composition | undefined>(undefined);

export const useBoardFilm = () => use(BoardFilm);

interface BoardRowAdoptProps {
  readonly planning: ReturnType<typeof usePlanningController>;
  readonly children: ReactNode;
}

export function BoardRowAdopt({ planning, children }: BoardRowAdoptProps) {
  const session = useEditorSession();
  const composition = useComposition(planning.item.id);
  const film = composition.data?.film;

  const { rowChanges, adoptRow } = useRowAdopt({
    page: planning.page,
    item: planning.item,
    session,
    show: planning.show,
    film,
  });

  const value = useMemo(
    () => ({ ...planning, rowChanges, adoptRow }),
    [adoptRow, planning, rowChanges],
  );

  return (
    <PlanningContext value={value}>
      <BoardFilm value={film}>{children}</BoardFilm>
    </PlanningContext>
  );
}

export interface RowAdoptOptions {
  readonly page: CreativePage;
  readonly item: ItemDetail;
  readonly session: EditorSession;
  readonly show: (version: PlanVersion) => void;
  readonly film: Composition | undefined;
}

export function useRowAdopt({ page, item, session, show, film }: RowAdoptOptions) {
  const lineage = useMemo(
    () => (film === undefined ? [] : productionLineage(item.doc.feedback, item.history, film)),
    [film, item.doc.feedback, item.history],
  );

  const book = page.book;
  const viewedId = page.kind === "board" ? page.version?.id : undefined;
  const viewedPlan = page.kind === "board" ? page.plan : undefined;

  const planFor = useCallback(
    (version: string): Concept | undefined => {
      if (viewedId === version && viewedPlan !== undefined) return viewedPlan;
      const local = session.get("storyDrafts").get(version);

      if (local !== undefined) return local;

      return rowPlan(book, version);
    },
    [book, session, viewedId, viewedPlan],
  );

  const changesBy = useMemo(() => {
    const found = new Map<string, readonly string[]>();

    for (const version of book.versions) {
      const changed = rowChangedCuts({
        lineage,
        version,
        row: planFor(version.id),
        film,
      });

      found.set(version.id, changed);
    }

    return found;
  }, [book.versions, film, lineage, planFor]);

  const rowChanges = useCallback(
    (version: string): readonly string[] => changesBy.get(version) ?? EMPTY,
    [changesBy],
  );

  const adoptRow = useCallback(
    (version: string) => {
      if (Option.isSome(runningAdopt(item.doc.feedback, version))) return;
      const entry = book.versions.find((candidate) => candidate.id === version);

      if (entry === undefined) return;

      if (viewedId !== version) show(entry);
      const [first, ...rest] = rowChanges(version);

      if (first === undefined) return;
      const plan = planFor(version);

      if (plan === undefined) return;

      requestAdopt(item.id, {
        key: JSON.stringify(["row", version, [first, ...rest], plan]),
        source: "row",
        base: version,
        shots: [first, ...rest],
        plan,
      });
    },
    [book.versions, item.doc.feedback, item.id, planFor, rowChanges, show, viewedId],
  );

  return { rowChanges, adoptRow };
}
