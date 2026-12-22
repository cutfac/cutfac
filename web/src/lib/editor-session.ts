import { Option, Predicate } from "effect";
import type { SetStateAction } from "react";

import type { LiveComposition } from "../../../src/core/composition.ts";
import type { ItemDetail } from "../api.ts";
import { captionTarget, retimeCaption, type CaptionEdit } from "./caption-edit.ts";
import { type SessionFields, initialFields } from "./editor-fields.ts";
import { EditorNavigation } from "./editor-navigation.ts";
import { EditorPreviews } from "./editor-previews.ts";
import {
  limitPromptDrafts,
  promptPages,
  retainedRequests,
  type PromptDraft,
  type StoryRequest,
} from "./editor-prompt-snapshot.ts";
import { restoredFields, savedFields } from "./editor-session-snapshot.ts";
import {
  hasDraft,
  remainingAttachments,
  withoutAcceptedPrompt,
  withoutPrompts,
  type AcceptedPrompt,
  saveCaption,
  type CaptionDraft,
  type EditorSnapshot,
} from "./editor-snapshot.ts";
import { Player } from "./player.ts";
import { remainingPointers } from "./pointer-draft.ts";
import type { FirstDraft } from "./pointer-handoff.ts";
import { NO_RUN, type LiveRun } from "./run.ts";
import { followTarget, rememberTarget } from "./selection-memory.ts";
import * as story from "./story-machine.ts";
import { NO_TARGET, type Target } from "./target.ts";

type RestoredDraft = Pick<FirstDraft, "message" | "creative"> & {
  readonly pick: Pick<FirstDraft, "agent" | "settings"> | undefined;
};

export class EditorSession {
  readonly navigation = new EditorNavigation();
  readonly player = new Player();
  item: ItemDetail | undefined;
  composition: LiveComposition | null | undefined;

  #firstDraft: RestoredDraft | undefined;
  #saved: EditorSnapshot | undefined;
  #promptHistory: PromptDraft[] = [];
  waitingKeys = new Map<string, string>();
  #selection: EditorSnapshot["selection"];
  #restoring: CaptionDraft | undefined;
  #owner: Pick<EditorSnapshot, "id" | "created"> | undefined;
  #run: LiveRun = NO_RUN;
  readonly #runListeners = new Set<() => void>();

  constructor(
    readonly previews?: EditorPreviews,
    saved?: EditorSnapshot,
    private readonly onAcceptPrompt?: (sent: AcceptedPrompt) => void,
    readonly watchAttachments = (notify: (paths: readonly string[]) => void) =>
      this.subscribe(() => notify(this.#fields.attachments)),
  ) {
    this.#saved = saved;
  }

  waiting = () => !!this.#saved;

  get firstDraft() {
    return this.#firstDraft;
  }

  #setFirstDraft(value: RestoredDraft | undefined) {
    if (this.#firstDraft === value) return;
    this.#firstDraft = value;

    for (const listener of this.#listeners) listener();
  }

  clearFirstDraft() {
    this.#setFirstDraft(undefined);
  }

  clearFirstPick() {
    const draft = this.#firstDraft;

    if (draft?.pick) this.#setFirstDraft({ ...draft, pick: undefined });
  }

  restoreFirstDraft({ message, versions, creative, agent, settings }: FirstDraft) {
    this.set("message", message);
    this.set("versions", versions);

    if (this.item?.doc.feedback.length === 0)
      this.#setFirstDraft({ message, creative, pick: { agent, settings } });
  }

  getRun = (): LiveRun => this.#run;

  setRun = (change: LiveRun | ((run: LiveRun) => LiveRun)): void => {
    const next = Predicate.isFunction(change) ? change(this.#run) : change;

    if (Object.is(next, this.#run)) return;
    this.#run = next;

    for (const listener of this.#runListeners) listener();
  };

  subscribeRun = (listener: () => void): (() => void) => {
    this.#runListeners.add(listener);

    return () => this.#runListeners.delete(listener);
  };

  #resumeCaption() {
    const saved = this.#restoring;

    if (!saved || !this.item) return;
    const doc = saved.imported?.base ?? this.composition;

    if (!doc) return;
    const { id, dir } = this.item;
    const { revision, shot, scope, range, caption, imported } = saved;
    this.#previous = saved.previous;
    this.#restoring = undefined;
    this.set("caption", {
      base: { ...doc, id, dir },
      ...(revision !== doc.revision && { awaitingRevision: revision }),
      range,
      caption,
      ...(shot !== undefined && { shot }),
      ...(scope !== undefined && { scope }),
      ...(imported && { source: imported.source }),
    });
  }

  snapshot(): EditorSnapshot | undefined {
    if (!this.#owner) return this.#saved;
    const f = this.#fields;

    return {
      ...this.#owner,
      ...savedFields(f, this.#promptHistory, this.waitingKeys),
      selection: this.#selection,
      time: this.player.position,
      muted: this.player.getState().muted,
      caption: f.caption ? saveCaption(f.caption, this.#previous) : this.#restoring,
    };
  }

  rememberItem(value: ItemDetail) {
    const first = this.#firstDraft;

    if (value.doc.feedback.length > 0) this.#firstDraft = undefined;

    const replaced =
      this.#owner !== undefined &&
      (this.#owner.id !== value.id || this.#owner.created !== value.doc.created);

    const changed = !this.item || replaced;
    this.item = value;
    this.#owner = { id: value.id, created: value.doc.created };
    const saved = this.#saved;
    this.#saved = undefined;

    if (replaced) {
      const abandoned = this.#fields.pointers;

      if (abandoned.some(({ pointer }) => pointer.part))
        void import("./pointer-frames.ts").then(({ releaseFrame }) => {
          for (const { pointer } of abandoned) if (pointer.part) releaseFrame(pointer.part.key);
        });

      this.#fields = initialFields();
      this.#promptHistory = [];
      this.waitingKeys.clear();
      this.#restoring = undefined;
      this.#selection = undefined;
      this.#previous = NO_TARGET;
      this.composition = undefined;
      this.#firstDraft = undefined;
      this.setRun(NO_RUN);
      this.player.restore(0, false);
    }

    if (saved && saved.id === value.id && saved.created === value.doc.created) {
      const restored = restoredFields(saved, value);

      this.#promptHistory = restored.promptHistory;
      this.waitingKeys = restored.waitingKeys;
      Object.assign(this.#fields, restored.fields);
      this.#selection = saved.selection;
      this.#restoring = saved.caption;
      this.player.restore(saved.time, saved.muted);
      this.#resumeCaption();
      this.#followSelection();
    }

    if (saved || changed || first !== this.#firstDraft)
      for (const listener of this.#listeners) listener();
  }
  #followSelection(doc = this.composition) {
    const { target, media, previewId, caption, mergeFilm } = this.#fields;

    if (
      !doc ||
      previewId ||
      mergeFilm ||
      caption ||
      this.#restoring ||
      (media && media !== doc.film.output)
    )
      return;

    const saved = this.#selection;

    if (saved) {
      this.set("target", followTarget(this.player, target, saved, doc));
      this.#selection = { ...saved, revision: doc.revision };
    } else this.#selection = Option.getOrUndefined(rememberTarget(doc, this.#fields));
  }
  rememberComposition(value: LiveComposition | null) {
    const changed =
      (this.composition == null) !== (value == null) ||
      this.composition?.revision !== value?.revision;

    const previous = this.composition?.revision;
    const mergeFilm = this.#fields.mergeFilm;

    this.composition = value;

    if (
      mergeFilm !== undefined &&
      (value === null || (value.revision !== previous && value.revision !== mergeFilm.revision))
    )
      this.set("mergeFilm", undefined);

    this.#followSelection();
    this.#resumeCaption();
    const edit = this.#fields.caption;

    if (value && this.item && edit && edit.awaitingRevision === value.revision) {
      const { id, dir } = this.item;
      const { awaitingRevision: _, ...draft } = edit;
      this.set("caption", { ...draft, base: { ...value, id, dir } });
    }

    if (changed) for (const listener of this.#listeners) listener();
  }
  clearView() {
    if (this.item === undefined && this.composition === undefined) return;

    this.item = undefined;
    this.composition = undefined;

    for (const listener of this.#listeners) listener();
  }

  get boxDraft() {
    const f = this.#fields;

    return f.boxMessage.trim() !== "" || f.boxAttachments.length > 0 || f.uploadingBox > 0;
  }

  get draft() {
    if (this.#saved) return hasDraft(this.#saved);
    const f = this.#fields;

    return (
      this.#restoring !== undefined ||
      f.storyRequests.size > 0 ||
      f.storyPromptDrafts.size > 0 ||
      f.storyDrafts.size > 0 ||
      f.outlineDrafts.size > 0 ||
      f.caption !== undefined ||
      f.message.trim() !== "" ||
      f.attachments.length > 0 ||
      f.pointers.length > 0 ||
      f.uploading > 0 ||
      this.boxDraft
    );
  }
  readonly #listeners = new Set<() => void>();
  #fields = initialFields();
  #previous: Target = NO_TARGET;

  beginCaption(edit: CaptionEdit, time?: number) {
    this.#previous = this.#fields.target;
    const selected = captionTarget(edit, this.#previous);
    const { num, den } = edit.base.film.fps;
    this.player.pause();

    if (edit.source) {
      this.set("media", edit.base.film.output);
      this.player.seekOnLoad(selected.start);
    } else
      this.player.seek(
        Math.min(selected.end - den / num, Math.max(selected.start, time ?? selected.start)),
      );
    this.set("caption", edit);
    this.set("target", selected);
  }

  cancelCaption() {
    const source = this.#fields.caption?.source;
    this.set("caption", undefined);

    if (source) {
      this.player.seekOnLoad(this.player.getState().time);
      this.set("media", source);
    }

    this.set("target", this.#previous);
  }

  editing = () => {
    const { caption, media } = this.#fields;

    return caption !== undefined && (media === undefined || media === caption.base.film.output);
  };
  imported = () => {
    const edit = this.#fields.caption;

    return edit?.source ? edit.base : undefined;
  };

  subscribe = (onChange: () => void) => {
    this.#listeners.add(onChange);

    return () => this.#listeners.delete(onChange);
  };

  rememberRequest(base: string, request?: StoryRequest) {
    if (request && request.text.length > story.MAX_PROMPT_CHARACTERS) return;
    const existing = this.#fields.storyRequests;
    const previous = existing.get(base);

    if (
      previous?.text === request?.text &&
      previous?.target === request?.target &&
      previous?.items === request?.items
    )
      return;
    const next = new Map(existing);

    if (request && story.keepPrompt(request.text)) next.set(base, request);
    else next.delete(base);
    this.set("storyRequests", next);
  }

  rememberPromptDrafts(base: string, drafts: ReadonlyMap<string, string>) {
    const previous = this.#fields.storyPromptDrafts.get(base);
    const kept = story.validDrafts(drafts, previous);

    if (previous === undefined ? kept.size === 0 : story.sameDrafts(previous, kept)) return;

    const history = this.#promptHistory.filter(
      ([page, key, text]) => page !== base || kept.get(key) === text,
    );

    for (const [key, text] of kept) {
      if (previous?.get(key) !== text) history.push([base, key, text]);
    }

    this.#promptHistory = limitPromptDrafts(history, this.#fields.storyRequests);
    const pages = promptPages(this.#promptHistory);

    for (const [page, key] of this.waitingKeys)
      if (!pages.get(page)?.has(key)) this.waitingKeys.delete(page);

    this.#fields.storyRequests = retainedRequests(this.#fields.storyRequests, pages);
    this.set("storyPromptDrafts", pages);
  }

  acceptPrompt(base: string, key?: string, text?: string, owner?: AcceptedPrompt) {
    const sent = owner ?? this.#owner;

    if (!sent) return;
    this.acknowledge(key && text ? { ...sent, prompt: [base, key, text] as const } : sent);
  }

  /** A request went through: drop what it took from the draft, wherever that draft is now. */
  acknowledge(sent: AcceptedPrompt) {
    this.clearFirstDraft();

    if (this.onAcceptPrompt) this.onAcceptPrompt(sent);
    else this.removePrompt(sent);
  }

  removePrompt(sent: AcceptedPrompt) {
    if (this.#saved) {
      const next = withoutAcceptedPrompt(this.#saved, sent);

      if (next === this.#saved) return;
      this.#saved = next;

      for (const listener of this.#listeners) listener();

      return;
    }

    if (this.#owner?.id !== sent.id || this.#owner.created !== sent.created) return;
    this.set("attachments", remainingAttachments(this.#fields.attachments, sent.attachments));
    this.set("pointers", remainingPointers(this.#fields.pointers, sent.pointerTokens));

    if (!sent.prompt) return;
    const [base, key, text] = sent.prompt;
    const drafts = new Map(this.#fields.storyPromptDrafts.get(base));

    for (const [id, body] of drafts)
      if (body === text && story.restoredDraftKey(id) === key) drafts.delete(id);
    this.rememberPromptDrafts(base, drafts);
  }

  clearPrompts() {
    if (this.#saved) this.#saved = withoutPrompts(this.#saved);
    this.#promptHistory = [];
    this.waitingKeys.clear();
    this.#fields.storyRequests = new Map();
    this.set("storyPromptDrafts", new Map());
  }

  get<K extends keyof SessionFields>(key: K) {
    return this.#fields[key];
  }

  set<K extends keyof SessionFields>(key: K, change: SetStateAction<SessionFields[K]>) {
    if (key === "storyPick") this.navigation.pick();
    this.#update(key, change);
  }

  /** Show a page on behalf of an edit, pin or result, not a user pick. */
  follow(pick: SessionFields["storyPick"]) {
    this.#update("storyPick", pick);
  }

  #update<K extends keyof SessionFields>(key: K, change: SetStateAction<SessionFields[K]>) {
    const old = this.#fields[key];
    const value = Predicate.isFunction(change) ? change(old) : change;

    if (Object.is(old, value)) return;

    if (key === "message") this.#firstDraft = undefined;

    const previousMedia = this.#fields.media;
    this.#fields[key] = value;

    if (key === "storyPick" && this.#fields.storyPick?.version !== this.#fields.canvasJump)
      this.#fields.canvasJump = undefined;

    if (key === "mergeFilm" && this.#fields.mergeFilm !== undefined) {
      if (previousMedia !== undefined && previousMedia !== this.#fields.mergeFilm.film.output)
        this.#fields.media = this.#fields.mergeFilm.film.output;

      this.#fields.previewId = undefined;
    }

    if (
      key === "media" &&
      this.#fields.mergeFilm !== undefined &&
      this.#fields.media !== this.#fields.mergeFilm.film.output
    )
      this.#fields.mergeFilm = undefined;

    if (key === "previewId" && this.#fields.previewId !== undefined)
      this.#fields.mergeFilm = undefined;

    const mediaChanged = this.#fields.media !== previousMedia;

    if (key === "target" || mediaChanged)
      this.#selection = Option.getOrUndefined(rememberTarget(this.composition, this.#fields));

    if (mediaChanged && previousMedia !== undefined) this.#fields.zoom = undefined;

    if (mediaChanged && this.#fields.caption && this.editing()) {
      const selected = captionTarget(this.#fields.caption, this.#previous);
      this.#fields.target = selected;
      this.player.seekOnLoad(selected.start);
    }

    if (key === "target" && this.#fields.caption && this.editing()) {
      const { caption, target } = this.#fields;
      this.#fields.caption = retimeCaption(caption, target);
      this.#fields.target = captionTarget(this.#fields.caption, target);
    }

    for (const listener of this.#listeners) listener();
  }

  leave() {
    const time = this.player.position;
    this.player.pause();
    this.player.seekOnLoad(time);
  }
}

export { useEditorSession, useSessionField } from "./editor-session-hooks.ts";
