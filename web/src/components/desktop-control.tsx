import { Link2Icon, LoaderCircleIcon } from "lucide-react";
import { createContext, useEffect, useLayoutEffect, useState } from "react";

import { videoId } from "../../../src/core/sceneSchema.ts";
import type { AgentName, WorkspaceInfo } from "../api.ts";
import { desktop, type ControlPresence, type ControlState } from "../desktop.ts";
import { href } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";
import { projectControlState, sameControlState } from "../lib/desktop-control-state.ts";
import type { EditorSession } from "../lib/editor-session.ts";
import type { EditorSessions } from "../lib/editor-sessions.ts";
import { routeOf } from "../lib/route.ts";

interface Seek {
  readonly id: string;
  readonly time: number;
  readonly sessions: EditorSessions;
  readonly done: () => void;
}

export const DesktopSeek = createContext<Seek | undefined>(undefined);

export function useDesktopControl(
  workspace: WorkspaceInfo | undefined,
  sessions: EditorSessions,
  editing: string | undefined,
) {
  const [seek, setSeek] = useState<Seek>();
  const root = workspace?.root;
  const name = workspace?.name;
  const bridge = desktop?.headless;

  useLayoutEffect(() => {
    if (!bridge || !root || root !== sessions.workspace) return;

    const stop = bridge.onShow((show) => {
      if (show.root !== root || !show.id) return;
      const { id, time } = show;
      location.hash = href("item", id);
      const done = () => setSeek((current) => (current?.done === done ? undefined : current));
      setSeek(time === undefined ? undefined : { sessions, id, time, done });
    });

    const cancelAway = () => {
      const [view, id] = routeOf(location.hash);
      setSeek((current) => (view === "item" && current?.id === id ? current : undefined));
    };

    addEventListener("hashchange", cancelAway);

    return () => {
      stop();
      removeEventListener("hashchange", cancelAway);
      setSeek((current) => (current?.sessions === sessions ? undefined : current));
    };
  }, [bridge, root, sessions]);

  useLayoutEffect(() => {
    if (!bridge || !root || name === undefined || root !== sessions.workspace) return;
    const focusedVideo = editing ? videoId(editing) : null;
    let last: ControlState | undefined;
    let session: EditorSession | undefined;
    let stopSession: (() => void) | undefined;
    let stopPlayer: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const report = (flush = false) => {
      const tabs = sessions.recentTabs();
      const focusedItem = focusedVideo && tabs.includes(focusedVideo) ? focusedVideo : null;
      const current = focusedItem && editing ? sessions.peek(editing) : undefined;

      if (session !== current) {
        stopSession?.();
        stopPlayer?.();
        session = current;
        stopSession = current?.subscribe(report);
        stopPlayer = current?.player.subscribe(() => {
          if (timer === undefined || current.player.getState().paused) report();
        });
      }

      const next = projectControlState({ root, name, tabs, focusedItem, session });

      if (
        !flush &&
        last &&
        current &&
        !current.player.getState().paused &&
        sameControlState(last, { ...next, playhead: last.playhead ?? null })
      ) {
        if (last.playhead !== next.playhead) timer ??= setTimeout(() => report(true), 200);

        return;
      }

      clearTimeout(timer);
      timer = undefined;

      if (sameControlState(last, next)) return;
      last = next;
      bridge.reportState(next);
    };

    report();
    const unsubscribe = sessions.subscribe(report);

    return () => {
      unsubscribe();
      stopPlayer?.();
      stopSession?.();
      clearTimeout(timer);
    };
  }, [bridge, root, name, sessions, editing]);

  return seek?.sessions === sessions && seek.id === editing && sessions.workspace === root
    ? seek
    : undefined;
}

const aliases = new Map<string, AgentName>([
  ["claude", "claude"],
  ["claude code", "claude"],
  ["claudecode", "claude"],
  ["codex", "codex"],
  ["openai codex", "codex"],
  ["codex cli", "codex"],
  ["opencode", "opencode"],
  ["open code", "opencode"],
  ["antigravity", "antigravity"],
  ["anti gravity", "antigravity"],
]);

const knownAgent = (label: string) =>
  aliases.get(
    label
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, " "),
  );

export function AgentPresence({ root }: { root: string }) {
  const { app: t, setup } = useMessages();
  const [records, setRecords] = useState<readonly ControlPresence[]>([]);
  useEffect(() => desktop?.headless?.onPresence(setRecords), []);
  const clients = records.filter((record) => record.root === root);
  const active = clients.filter((record) => record.working);

  const label = ({ agent, clientInfo, working, activity }: ControlPresence) => {
    const known = knownAgent(agent) ?? knownAgent(clientInfo.name);

    const name = known
      ? setup.agents[known]
      : /^[A-Za-z][A-Za-z0-9]{0,15}$/.test(agent)
        ? agent
        : t.externalAgent;

    if (!working) return t.connected(name);

    return activity ? t.workingActivity(name, activity) : t.working(name);
  };

  const first = active[0] ?? clients[0];

  if (!first) return null;
  const summary = clients.length === 1 ? label(first) : t.clients(clients.length, active.length);

  return (
    <output
      title={clients
        .map((client) =>
          client.working && client.itemId ? `${label(client)} (${client.itemId})` : label(client),
        )
        .join("\n")}
      className="flex max-w-72 shrink-0 items-center gap-1.5 text-xs text-muted-foreground [-webkit-app-region:no-drag]"
    >
      {first.working ? (
        <LoaderCircleIcon className="size-3.5 shrink-0 motion-safe:animate-spin" />
      ) : (
        <Link2Icon className="size-3.5 shrink-0" />
      )}
      <span className="truncate">{summary}</span>
    </output>
  );
}
