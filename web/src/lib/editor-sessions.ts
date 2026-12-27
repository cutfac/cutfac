import { Option } from "effect";

import { videoId } from "../../../src/core/sceneSchema.ts";
import { EditorPreviews } from "./editor-previews.ts";
import { EditorSession } from "./editor-session.ts";
import {
  hasDraft,
  promptOverflow,
  readRecentTabs,
  readSessions,
  readTabRoutes,
  readTabs,
  withoutAcceptedPrompt,
  withoutPrompts,
  writeSessions,
  type AcceptedPrompt,
  type EditorSnapshot,
} from "./editor-snapshot.ts";
import {
  closeTab as closeTabs,
  keepOnly as keepTabs,
  MAX_TABS,
  NO_TABS,
  openTab,
  restoreTabs,
  trimTabs,
  type OpenTabs,
} from "./editor-tabs.ts";

export class EditorSessions {
  readonly #items = new Map<string, EditorSession>();
  readonly #generations = new Map<string, WeakRef<EditorSession>>();
  readonly #previews = new EditorPreviews();
  dispose = () => this.#previews.dispose();
  readonly #listeners = new Set<() => void>();
  readonly #attachmentListeners = new Set<(id: string, paths: readonly string[]) => void>();
  #drafts: ReadonlySet<string> = new Set();
  #busy: Option.Option<ReadonlySet<string>> = Option.none();
  #trimOwed = false;
  #active: string | undefined;
  #tabs: OpenTabs = NO_TABS;
  #recent: readonly string[];
  readonly #views = new Map<string, EditorSnapshot>();
  #queued = false;

  constructor(
    readonly workspace = "",
    saved: string | null = null,
    private readonly write?: (json: string) => void,
  ) {
    for (const view of readSessions(workspace, saved)) {
      this.#views.delete(view.id);
      this.#views.set(view.id, view);
    }

    this.#trimPrompts();
    this.#drafts = new Set([...this.#views.values()].flatMap((v) => (hasDraft(v) ? [v.id] : [])));
    this.#tabs = restoreTabs(readTabs(workspace, saved), readTabRoutes(workspace, saved));
    this.#recent = this.#ordered(readRecentTabs(workspace, saved));
  }

  #persist() {
    if (!this.write || this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      this.write?.(
        writeSessions(
          this.workspace,
          [...this.#views.values()],
          this.#tabs.ids,
          [...this.#tabs.routes],
          this.#recent,
        ),
      );
    });
  }

  #save(id: string, session: EditorSession) {
    const view = session.snapshot();

    if (!view) return;
    const previous = this.#views.get(id);
    this.#views.set(id, view);

    if (view.attachments !== previous?.attachments)
      for (const notify of this.#attachmentListeners) notify(id, view.attachments);

    if (
      (view.storyPromptDrafts || view.storyRequests) &&
      !previous?.storyPromptDrafts &&
      !previous?.storyRequests
    )
      this.#trimPrompts();

    this.#persist();
  }

  #trimPrompts() {
    for (const view of promptOverflow([...this.#views.values()])) {
      const active = this.#generations.get(view.id)?.deref();

      if (active) active.clearPrompts();
      else this.#replaceClosed(view.id, withoutPrompts(view));
    }
  }

  #replaceClosed(id: string, view: EditorSnapshot) {
    this.#generations.delete(id);
    this.#views.set(id, view);
    this.#markDraft(id, hasDraft(view));
  }

  #acceptPrompt(id: string, sent: AcceptedPrompt) {
    const active = this.#generations.get(id)?.deref();

    if (active) return active.removePrompt(sent);
    const view = this.#views.get(id);

    if (!view) return;
    const next = withoutAcceptedPrompt(view, sent);

    if (next === view) return;
    this.#replaceClosed(id, next);
    this.#persist();
  }

  #markDraft(id: string, draft: boolean) {
    if (draft === this.#drafts.has(id)) return;
    const next = new Set(this.#drafts);

    if (draft) next.add(id);
    else next.delete(id);
    this.#drafts = next;

    for (const listener of this.#listeners) listener();
  }

  #keep = (id: string) =>
    id === this.#active ||
    Option.match(this.#busy, {
      onNone: () => true,
      onSome: (busy) => busy.has(id) || [...this.#drafts].some((route) => videoId(route) === id),
    });

  #leave(id: string) {
    const keys = [...this.#items.keys()].filter((key) => videoId(key) === id);

    for (const key of keys) {
      const session = this.#items.get(key);

      if (!session) continue;
      this.#save(key, session);
      this.#items.delete(key);
    }
  }

  #prune(route: string) {
    const video = videoId(route);

    const keys = [...this.#items.keys()].filter(
      (key) => videoId(key) === video && key !== route && key !== video,
    );

    for (const key of keys) {
      const session = this.#items.get(key);

      if (!session) continue;
      this.#save(key, session);
      this.#items.delete(key);
    }
  }

  #ordered(previous: readonly string[]) {
    const open = new Set(this.#tabs.ids);

    return [...previous.filter((id) => open.delete(id)), ...open];
  }

  #setTabs(tabs: OpenTabs, focused?: string) {
    this.#tabs = tabs;
    // The tab eviction clock also advances on background opens, which aren't focus changes.
    this.#recent = this.#ordered(focused ? [focused, ...this.#recent] : this.#recent);
    this.#persist();

    for (const listener of this.#listeners) listener();
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);

    return () => this.#listeners.delete(listener);
  };
  drafts = () => this.#drafts;
  tabs = () => this.#tabs;
  recentTabs = () => this.#recent;

  markBusy(ids: ReadonlySet<string>) {
    if (Option.isSome(this.#busy)) {
      this.#busy = Option.some(ids);

      return;
    }

    this.#busy = Option.some(ids);

    if (!this.#trimOwed) return;
    this.#trimOwed = false;

    if (this.#tabs.ids.length <= MAX_TABS) return;
    const next = trimTabs(this.#tabs, this.#keep);

    if (next === this.#tabs) return;
    const removed = this.#tabs.ids.filter((id) => !next.ids.includes(id));

    for (const id of removed) this.#leave(id);
    this.#setTabs(next);
  }

  activate(route: string) {
    this.#active = videoId(route);
    const view = this.#views.get(route);

    if (view) {
      this.#views.delete(route);
      this.#views.set(route, view);
    }

    this.#prune(route);

    if (Option.isNone(this.#busy)) this.#trimOwed = true;
    const next = openTab(this.#tabs, route, this.#keep);
    const evicted = this.#tabs.ids.filter((id) => !next.ids.includes(id));

    for (const id of evicted) this.#leave(id);
    this.#setTabs(next, this.#active);
  }

  /** Opens a video as a tab without going to it, as a modified click on a link does in a browser. */
  openInBackground(route: string) {
    const next = openTab(this.#tabs, route, this.#keep);

    if (next === this.#tabs) return;

    for (const id of this.#tabs.ids.filter((existing) => !next.ids.includes(existing)))
      this.#leave(id);

    if (Option.isNone(this.#busy)) this.#trimOwed = true;
    this.#setTabs(next);
  }

  closeTab(id: string): Option.Option<string> {
    const closed = closeTabs(this.#tabs, id);

    if (closed.tabs === this.#tabs) return Option.none();
    this.#leave(id);
    this.#setTabs(closed.tabs);

    return closed.next;
  }

  keepOnly(exists: (id: string) => boolean) {
    const next = keepTabs(this.#tabs, exists);

    if (next === this.#tabs) return;
    const removed = this.#tabs.ids.filter((id) => !next.ids.includes(id));

    for (const id of removed) this.#leave(id);
    this.#setTabs(next);
  }

  invalidate = (affects: (id: string) => boolean = () => true) => {
    for (const [id, session] of this.#items) if (affects(id)) session.clearView();
  };

  peek(id: string): EditorSession | undefined {
    return this.#items.get(id);
  }

  open(id: string) {
    const existing = this.#items.get(id);

    if (existing) return existing;

    const active = new EditorSession(
      this.#previews,
      this.#views.get(id),
      (sent) => this.#acceptPrompt(id, sent),
      (notify) => {
        const watch = (route: string, paths: readonly string[]) => {
          if (route === id) notify(paths);
        };

        this.#attachmentListeners.add(watch);

        return () => this.#attachmentListeners.delete(watch);
      },
    );

    // A closed tab can still flush work until another session replaces it.
    const generation = new WeakRef(active);
    this.#generations.set(id, generation);

    if (this.write) {
      let last = 0;
      active.player.subscribe(() => {
        if (this.#generations.get(id) !== generation) return;
        const { duration, paused } = active.player.getState();

        if (!duration || active.waiting()) return;
        const now = performance.now();

        if ((!paused || active.player.scrubbing) && now - last < 500) return;
        last = now;
        this.#save(id, active);
      });
    }

    active.subscribe(() => {
      if (this.#generations.get(id) !== generation) return;
      this.#save(id, active);
      this.#markDraft(id, active.draft);
    });

    this.#items.set(id, active);

    return active;
  }
}
