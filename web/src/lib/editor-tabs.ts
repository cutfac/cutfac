import { Array, Option, Schema } from "effect";

import { videoId } from "../../../src/core/sceneSchema.ts";
import type { ItemWork } from "./work.ts";

export const MAX_TABS = 8;

export type TabMark = "working" | "waiting" | "review" | "failed";

export function tabMark(work: ItemWork): Option.Option<TabMark> {
  switch (work.kind) {
    case "working":
    case "rendering":
      return Option.some("working");
    case "approval":
    case "question":
      return Option.some("waiting");
    case "versions":
    case "result":
      return Option.some("review");
    case "halted":
    case "renderFailed":
      return Option.some("failed");
    case "quiet":
      return Option.none();
  }
}

export interface OpenTabs {
  readonly ids: ReadonlyArray<string>;
  readonly seen: ReadonlyMap<string, number>;
  readonly routes: ReadonlyMap<string, string>;
  readonly clock: number;
}

export interface TabClose {
  readonly tabs: OpenTabs;
  readonly next: Option.Option<string>;
}

export const NO_TABS: OpenTabs = {
  ids: [],
  seen: new Map(),
  routes: new Map(),
  clock: 0,
};

const decodeRoute = Schema.decodeUnknownOption(Schema.NonEmptyString);

function savedVideoId(route: string): Option.Option<string> {
  return Option.map(decodeRoute(route), videoId);
}

export function tabRouteFits(id: string, route: string): boolean {
  return Option.contains(savedVideoId(route), id);
}

export function restoreTabs(
  ids: ReadonlyArray<string>,
  savedRoutes: ReadonlyArray<readonly [string, string]> = [],
): OpenTabs {
  const unique = [...new Set(Array.getSomes(ids.map(savedVideoId)))];

  if (unique.length === 0) return NO_TABS;

  const routes = new Map<string, string>();

  for (const [savedId, route] of savedRoutes) {
    const id = videoId(savedId);

    if (!unique.includes(id) || !tabRouteFits(id, route)) continue;
    routes.set(id, route);
  }

  return {
    ids: unique,
    seen: new Map(unique.map((id, index) => [id, index + 1])),
    routes,
    clock: unique.length,
  };
}

export function tabRoute(tabs: OpenTabs, id: string): string {
  return tabs.routes.get(id) ?? id;
}

export function trimTabs(tabs: OpenTabs, keep: (id: string) => boolean): OpenTabs {
  if (tabs.ids.length <= MAX_TABS) return tabs;

  let recent: string | undefined;
  let latest = -Infinity;

  for (const id of tabs.ids) {
    const order = tabs.seen.get(id) ?? 0;

    if (order >= latest) {
      latest = order;
      recent = id;
    }
  }

  const ids = [...tabs.ids];
  let removed = false;

  while (ids.length > MAX_TABS) {
    let evict: string | undefined;
    let oldest = Infinity;

    for (const candidate of ids) {
      if (candidate === recent || keep(candidate)) continue;
      const order = tabs.seen.get(candidate) ?? 0;

      if (order < oldest) {
        oldest = order;
        evict = candidate;
      }
    }

    if (evict === undefined) break;
    ids.splice(ids.indexOf(evict), 1);
    removed = true;
  }

  if (!removed) return tabs;

  const seen = new Map<string, number>();
  const routes = new Map<string, string>();

  for (const id of ids) {
    const order = tabs.seen.get(id);

    if (order !== undefined) seen.set(id, order);
    const route = tabs.routes.get(id);

    if (route !== undefined) routes.set(id, route);
  }

  return { ids, seen, routes, clock: tabs.clock };
}

export function openTab(tabs: OpenTabs, route: string, keep: (id: string) => boolean): OpenTabs {
  const id = videoId(route);
  const clock = tabs.clock + 1;
  const seen = new Map(tabs.seen);
  const routes = new Map(tabs.routes);

  seen.set(id, clock);
  routes.set(id, route);

  const ids = tabs.ids.includes(id) ? tabs.ids : [...tabs.ids, id];

  return trimTabs({ ids, seen, routes, clock }, keep);
}

export function closeTab(tabs: OpenTabs, id: string): TabClose {
  const index = tabs.ids.indexOf(id);

  if (index === -1) return { tabs, next: Option.none() };

  const neighbour = tabs.ids[index + 1] ?? tabs.ids[index - 1];
  const ids = tabs.ids.filter((candidate) => candidate !== id);
  const seen = new Map(tabs.seen);
  const routes = new Map(tabs.routes);

  seen.delete(id);
  routes.delete(id);

  return {
    tabs: { ids, seen, routes, clock: tabs.clock },
    next: neighbour === undefined ? Option.none() : Option.some(tabRoute(tabs, neighbour)),
  };
}

export function keepOnly(tabs: OpenTabs, exists: (id: string) => boolean): OpenTabs {
  const ids = tabs.ids.filter(exists);

  if (ids.length === tabs.ids.length) return tabs;

  const seen = new Map<string, number>();
  const routes = new Map<string, string>();

  for (const id of ids) {
    const order = tabs.seen.get(id);

    if (order !== undefined) seen.set(id, order);
    const route = tabs.routes.get(id);

    if (route !== undefined) routes.set(id, route);
  }

  return ids.length === 0 ? NO_TABS : { ids, seen, routes, clock: tabs.clock };
}

export function stepTab(tabs: OpenTabs, active: string, delta: 1 | -1): Option.Option<string> {
  const index = tabs.ids.indexOf(active);

  if (index === -1) return Option.none();
  const next = tabs.ids[(index + delta + tabs.ids.length) % tabs.ids.length];

  return next === undefined ? Option.none() : Option.some(tabRoute(tabs, next));
}

export function nthTab(tabs: OpenTabs, n: number): Option.Option<string> {
  if (n < 1) return Option.none();
  const id = tabs.ids[n - 1];

  return id === undefined ? Option.none() : Option.some(tabRoute(tabs, id));
}
