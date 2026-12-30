import { Option, Schema } from "effect";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { api, onWorkspaceChange, type AgentChoice, type AgentStatus, type Plan } from "./api.ts";
import { desktop, type AccountState, type CutfacAccount, type CutfacDesktop } from "./desktop.ts";
import { failedAfter, LiveState, shownOf } from "./lib/live.ts";
import { modelPreferences } from "./lib/model-preferences.ts";
import type { ModelPicks, PickModel } from "./lib/models.ts";
import { errorText } from "./lib/notify.ts";
import { cancelCause, markCause } from "./lib/paint-timing.ts";
import { routeOf, type Route } from "./lib/route.ts";
import { readStored, writeStored } from "./lib/storage.ts";

const LOADING = LiveState.Loading();

interface Loaded<T> {
  key: string;
  /** Which reload produced this, so a reload refetches even for the same key. */
  version: number;
  state: LiveState<T>;
}

export interface Live<T> {
  state: LiveState<T>;
  /** What `state` has to show, for code that needs only the value. */
  data: T | undefined;
  reload: () => void;
  /** Show a server response right away instead of waiting for the change event. */
  setData: (data: T) => void;
}

/**
 * Load data for `key` and reload whenever the workspace changes on disk, so agent writes show
 * up without a refresh. A new key drops the previous key's data instead of showing it stale.
 */
export function useLive<T>(
  key: string,
  load: () => Promise<T>,
  initial?: T,
  item?: string,
): Live<T> {
  const [version, setVersion] = useState(0);

  const [loaded, setLoaded] = useState<Loaded<T>>(() => ({
    key,
    version,
    state: initial === undefined ? LOADING : LiveState.Loaded({ data: initial }),
  }));

  const fetchData = useEffectEvent(load);
  const generation = useRef(0);

  useEffect(
    () =>
      onWorkspaceChange((affects) => {
        if (item === undefined || affects(item)) setVersion((v) => v + 1);
      }),
    [item],
  );

  useEffect(() => {
    const turn = generation.current;
    let current = true;
    queueMicrotask(() => {
      if (!current || turn !== generation.current) return;
      fetchData().then(
        (data) => {
          if (current && turn === generation.current)
            setLoaded({ key, version, state: LiveState.Loaded({ data }) });
        },
        (cause) => {
          if (!current || turn !== generation.current) return;

          // Another key's data never carries over.
          setLoaded((prev) => ({
            key,
            version,
            state: failedAfter(errorText(cause), prev.key === key ? prev.state : LOADING),
          }));
        },
      );
    });

    return () => {
      current = false;
    };
  }, [key, version]);

  const state = loaded.key === key ? loaded.state : LOADING;

  return {
    state,
    data: Option.getOrUndefined(shownOf(state)),
    reload: () => setVersion((v) => v + 1),
    setData: (data) => {
      generation.current++;
      setLoaded({ key, version, state: LiveState.Loaded({ data }) });
    },
  };
}

/**
 * The plan, reloaded as the workspace changes, which is when a new video counts, and as the desktop
 * app hears back about its license key.
 */
export function usePlan(): Live<Plan> {
  const plan = useLive("plan", api.plan);
  const reload = useEffectEvent(plan.reload);

  useEffect(() => desktop?.onLicenseChange(() => reload()), []);

  return plan;
}

interface LoadedAccount {
  client: CutfacAccount;
  state: AccountState;
}

/** The Cutfac account, loaded on mount and kept current through the desktop app. */
export function useAccount(
  desktopApi: CutfacDesktop | undefined = desktop,
): AccountState | undefined {
  const [loaded, setLoaded] = useState<LoadedAccount>();

  useEffect(() => {
    const client = desktopApi?.account;

    if (client === undefined) return;

    let active = true;
    let received = false;

    const update = (state: AccountState) => {
      if (!active) return;
      received = true;
      setLoaded({ client, state });
    };

    const unsubscribe = client.onChange(update);
    client.get().then(
      (state) => {
        if (active && !received) setLoaded({ client, state });
      },
      () => undefined,
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [desktopApi]);

  if (loaded === undefined) return undefined;

  return loaded.client === desktopApi?.account ? loaded.state : undefined;
}

// The last list read, so a page that opens shows the agents at once while it checks again.
let knownStatuses: ReadonlyArray<AgentStatus> | undefined;

let checkedAt = -Infinity;

let statusRevision = 0;

let refreshSeq = 0;

let checkingAgents:
  | ReturnType<typeof Promise.withResolvers<ReadonlyArray<AgentStatus>>>
  | undefined;

export function checkAgents(fresh = false) {
  if (!fresh && checkingAgents) return checkingAgents.promise;

  const pending = Promise.withResolvers<ReadonlyArray<AgentStatus>>();
  const request = fresh ? api.agents({ fresh: true }) : api.agents();
  request
    .finally(() => {
      if (checkingAgents === pending) checkingAgents = undefined;
    })
    .then(pending.resolve, pending.reject);

  // Existing discovery listeners must not publish a cached answer ahead of a fresh check.
  checkingAgents?.resolve(pending.promise);
  checkingAgents = pending;

  return pending.promise;
}

const agentListeners = new Set<(list: ReadonlyArray<AgentStatus>) => void>();

export function publishAgentStatuses(list: ReadonlyArray<AgentStatus>) {
  knownStatuses = list;
  checkedAt = performance.now();
  statusRevision += 1;

  for (const listener of agentListeners) listener(list);
}

export const agentStatusRevision = () => statusRevision;

export function refreshAgentStatuses() {
  const turn = ++refreshSeq;
  const pending = checkingAgents?.promise;

  const start = () => {
    const before = statusRevision;

    return api.agents({ fresh: true }).then(
      (fresh) => {
        if (turn === refreshSeq && statusRevision === before) publishAgentStatuses(fresh);
      },
      () => undefined,
    );
  };

  return pending === undefined ? start() : pending.then(start, start);
}

/**
 * Check installed agents on mount and share updates across open composers.
 * Undefined until it loads or when it fails; then every agent stays selectable, and the server
 * says why when one cannot start.
 */
export function useAgentStatuses(): ReadonlyArray<AgentStatus> | undefined {
  return useAgentDiscovery(false).statuses;
}

export function useAgentDiscovery(fresh: boolean) {
  const [statuses, setStatuses] = useState(fresh ? undefined : knownStatuses);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  function retry() {
    setFailed(false);
    setAttempt((previous) => previous + 1);
  }

  useEffect(() => {
    let current = true;

    const receive = (list: ReadonlyArray<AgentStatus>) => {
      current = false;
      setFailed(false);
      setStatuses(list);
    };

    agentListeners.add(receive);

    if (fresh || attempt > 0 || performance.now() - checkedAt > 15000)
      checkAgents(fresh || attempt > 0).then(
        (list) => {
          if (current) publishAgentStatuses(list);
        },
        () => {
          if (current) setFailed(true);
        },
      );
    else if (knownStatuses) receive(knownStatuses);

    return () => {
      current = false;
      agentListeners.delete(receive);
    };
  }, [fresh, attempt]);

  return { statuses, failed, retry };
}

/** Whether the user can pick an agent: it is installed, or the list has not said otherwise. */
export const agentInstalled = (
  statuses: ReadonlyArray<AgentStatus> | undefined,
  agent: AgentStatus["agent"],
) =>
  statuses === undefined || statuses.some((status) => status.agent === agent && status.installed);

const readRoute = () => routeOf(location.hash);

export function useHashRoute(): Route {
  const [route, setRoute] = useState(readRoute);

  useEffect(() => {
    const onHash = () => {
      const next = readRoute();

      if (next[0] === "item") markCause("switch");
      else cancelCause("switch");
      setRoute(next);
    };

    addEventListener("hashchange", onHash);

    return () => removeEventListener("hashchange", onHash);
  }, []);

  return route;
}

export const href = (view: string, id?: string) =>
  id === undefined ? `#/${view}` : `#/${view}/${encodeURIComponent(id)}`;

/** Browser preferences seed new chats. A choice in this composer survives catalog refreshes. */
export function useModelPicks(
  statuses: ReadonlyArray<AgentStatus> | undefined,
  root?: string,
  id?: string,
) {
  const preferences = useMemo(() => modelPreferences(root, id), [root, id]);
  const [chosen, setChosen] = useState<AgentChoice>();
  const [picks, setPicks] = useState<Partial<ModelPicks>>({});

  const pick: PickModel = (agent, settings) => {
    setChosen(agent);

    if (settings !== undefined) setPicks((previous) => ({ ...previous, [agent]: settings }));
    preferences.save(agent, settings);
  };

  return {
    chosen: chosen ?? preferences.chosen,
    picks: preferences.picks(statuses, picks),
    pick,
  };
}

const SIDEBAR_OPEN_KEY = "cutfac.sidebar.open";

const readSidebarOpen = () => readStored(SIDEBAR_OPEN_KEY) !== "false";

type SidebarOpen = readonly [open: boolean, setOpen: (open: boolean) => void];

/** Whether the sidebar is open: the user's saved choice, the same on every page. */
export function useSidebarOpen(): SidebarOpen {
  const [open, setOpen] = useState(readSidebarOpen);

  return [
    open,
    (next) => {
      setOpen(next);
      writeStored(SIDEBAR_OPEN_KEY, String(next));
    },
  ];
}

/** The sidebar's width in pixels when nobody has dragged it: the sidebar's own 14rem. */
export const SIDEBAR_WIDTH = 224;

const SIDEBAR_MIN_WIDTH = 192;

const SIDEBAR_MAX_WIDTH = 400;

const SIDEBAR_WIDTH_KEY = "cutfac.sidebar.width";

/** A width the sidebar can take, whole pixels between the narrowest and the widest. */
export function clampSidebarWidth(width: number): number {
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
}

const decodeWidth = Schema.decodeUnknownOption(
  Schema.FiniteFromString.check(Schema.isGreaterThan(0)),
);

function readSidebarWidth(): number {
  return Option.match(decodeWidth(readStored(SIDEBAR_WIDTH_KEY)), {
    onNone: () => SIDEBAR_WIDTH,
    onSome: clampSidebarWidth,
  });
}

/** The sidebar's width: what the user dragged it to, the same on every page. */
export function useSidebarWidth(): readonly [width: number, setWidth: (width: number) => void] {
  const [width, setWidth] = useState(readSidebarWidth);

  return [
    width,
    (next) => {
      setWidth(next);

      writeStored(SIDEBAR_WIDTH_KEY, String(next));
    },
  ];
}
