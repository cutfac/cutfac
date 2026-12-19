import { Option, Schema } from "effect";

import { RunEvent } from "../../../src/core/agentParse.ts";
import { apiUrl, q } from "./client.ts";

export type RunMessage = RunEvent | { readonly type: "run"; readonly subject: string };

type Listener = (event: MessageEvent<string>) => void;

/** More than twice the server's ping interval. A proxy can go quiet without closing the stream. */
export const SILENT_MS = 60_000;

function watchedStream(
  path: string,
  receive: Listener,
  onReopen: () => void = () => {},
  onOpen: () => void = () => {},
) {
  let source: EventSource | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let connected = false;
  let retry = 500;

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

      onOpen();

      if (connected) onReopen();

      connected = true;
      retry = 500;
      heard();
    });

    next.addEventListener("error", () => {
      if (source !== next) return;
      clearTimeout(silence);
      connected = true;
      silence = setTimeout(open, retry);
      retry = Math.min(8000, retry * 2);
    });

    const message = (event: MessageEvent<string>) => {
      if (source !== next) return;

      heard();

      if (event.type !== "ping") receive(event);
    };

    for (const name of ["ping", "change", "run", "agent", "render", "composition"]) {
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

export const onImportRun = (
  id: string,
  listener: (message: RunMessage) => void,
  onOpen?: () => void,
) => watchedStream(`/api/import/run${q(id)}`, runListener(listener), undefined, onOpen);

type OnChange = (affects: (id: string) => boolean) => void;

const changes = new Set<OnChange>();

const fileBatch = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ items: Schema.NonEmptyArray(Schema.NonEmptyString) })),
);

const notify = (event?: MessageEvent<string>) => {
  const batch = fileBatch(event?.data);

  const paths = Option.isSome(batch)
    ? batch.value.items.map((path) => path.normalize().toLowerCase())
    : undefined;

  const affects = (id: string) => {
    if (!paths) return true;
    const name = id.normalize().toLowerCase();

    return paths.some(
      (path) => path === name || path.startsWith(name + "/") || name.startsWith(path + "/"),
    );
  };

  for (const listener of changes) listener(affects);
};

interface Feed {
  listeners: Set<Listener>;
  opened: Set<() => void>;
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

export function onWorkspaceChange(listener: OnChange): () => void {
  changes.add(listener);
  syncWorkspace();

  return () => {
    changes.delete(listener);
    syncWorkspace();
  };
}

function editorFeed(id: string): Feed {
  const listeners = new Set<Listener>();
  const opened = new Set<() => void>();

  const close = watchedStream(
    `/api/events${q(id)}`,
    (event) => {
      if (event.type === "change") return notify(event);

      for (const listener of listeners) listener(event);
    },
    notify,
    () => {
      for (const listener of opened) listener();
    },
  );

  const feed = { listeners, opened, close };
  editors.set(id, feed);
  syncWorkspace();

  return feed;
}

export function onItemEvent(id: string, listener: Listener, onOpen?: () => void) {
  const feed = editors.get(id) ?? editorFeed(id);
  feed.listeners.add(listener);

  if (onOpen !== undefined) feed.opened.add(onOpen);

  return () => {
    if (onOpen !== undefined) feed.opened.delete(onOpen);

    if (!feed.listeners.delete(listener) || feed.listeners.size > 0) return;

    feed.close();
    editors.delete(id);
    syncWorkspace();
  };
}

export const onAgentRun = (
  id: string,
  listener: (message: RunMessage) => void,
  onOpen?: () => void,
) => onItemEvent(id, runListener(listener), onOpen);
