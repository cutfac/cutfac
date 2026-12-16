import { Option, Schema } from "effect";

import { RunEvent } from "../../../src/core/agentParse.ts";
import { apiUrl, q } from "./client.ts";

export type RunMessage = RunEvent | { readonly type: "run"; readonly subject: string };

type Listener = (event: MessageEvent<string>) => void;

/** More than twice the server's ping interval. A proxy can go quiet without closing the stream. */
export const SILENT_MS = 60_000;

function watchedStream(path: string, receive: Listener, onReopen: () => void = () => {}) {
  let source: EventSource | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let connected = false;

  const heard = () => {
    clearTimeout(silence);
    silence = setTimeout(open, SILENT_MS);
  };

  function open() {
    source?.close();
    const next = new EventSource(apiUrl(path));
    source = next;

    next.addEventListener("open", () => {
      if (source !== next) return;

      if (connected) onReopen();

      connected = true;
      heard();
    });

    const message = (event: MessageEvent<string>) => {
      if (source !== next) return;

      heard();

      if (event.type !== "ping") receive(event);
    };

    for (const name of ["ping", "change", "run", "agent", "render"]) {
      next.addEventListener(name, message);
    }

    heard();
  }

  open();

  return () => {
    clearTimeout(silence);
    source?.close();
    source = undefined;
  };
}

const decodeRunEvent = Schema.decodeUnknownOption(Schema.fromJsonString(RunEvent));

const runListener =
  (listener: (message: RunMessage) => void): Listener =>
  (event) => {
    if (event.type === "run") listener({ type: "run", subject: event.data });

    if (event.type !== "agent") return;

    const message = decodeRunEvent(event.data);

    if (Option.isSome(message)) listener(message.value);
  };

export const onImportRun = (id: string, listener: (message: RunMessage) => void) =>
  watchedStream(`/api/import/run${q(id)}`, runListener(listener));

const changes = new Set<() => void>();

const notify = () => {
  for (const listener of changes) listener();
};

interface Feed {
  listeners: Set<Listener>;
  close: () => void;
}

const editors = new Map<string, Feed>();

let closeWorkspace: (() => void) | undefined;

// An open editor already carries workspace changes on its connection.
function syncWorkspace() {
  if (editors.size === 0 && changes.size > 0) {
    // React mounts the workspace and editor subscribers in the same turn.
    queueMicrotask(() => {
      if (editors.size === 0 && changes.size > 0) {
        closeWorkspace ??= watchedStream("/api/events", notify, notify);
      }
    });
  } else {
    closeWorkspace?.();
    closeWorkspace = undefined;
  }
}

export function onWorkspaceChange(listener: () => void): () => void {
  changes.add(listener);
  syncWorkspace();

  return () => {
    changes.delete(listener);
    syncWorkspace();
  };
}

function editorFeed(id: string): Feed {
  const listeners = new Set<Listener>();

  const close = watchedStream(
    `/api/events${q(id)}`,
    (event) => {
      if (event.type === "change") return notify();

      for (const listener of listeners) listener(event);
    },
    notify,
  );

  const feed = { listeners, close };
  editors.set(id, feed);
  syncWorkspace();

  return feed;
}

export function onItemEvent(id: string, listener: Listener) {
  const feed = editors.get(id) ?? editorFeed(id);
  feed.listeners.add(listener);

  return () => {
    if (!feed.listeners.delete(listener) || feed.listeners.size > 0) return;

    feed.close();
    editors.delete(id);
    syncWorkspace();
  };
}

export const onAgentRun = (id: string, listener: (message: RunMessage) => void) =>
  onItemEvent(id, runListener(listener));
