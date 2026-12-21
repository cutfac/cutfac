import type { ItemDetail } from "../api.ts";
import type { SessionFields } from "./editor-fields.ts";
import {
  planningSnapshot,
  promptPages,
  retainedRequests,
  savedPrompts,
  type PromptDraft,
} from "./editor-prompt-snapshot.ts";
import type { EditorSnapshot } from "./editor-snapshot.ts";
import { storedDraft } from "./pointer-draft.ts";

/** The session's fields as its snapshot keeps them. */
export function savedFields(
  fields: SessionFields,
  history: readonly PromptDraft[],
  waiting: ReadonlyMap<string, string>,
) {
  return {
    ...planningSnapshot(fields, history, waiting),
    target: fields.target,
    loop: fields.loop,
    zoom: fields.zoom,
    media: fields.media,
    tab: fields.tab,
    history: fields.history,
    previewId: fields.previewId,
    message: fields.message,
    versions: fields.versions,
    boxMessage: fields.boxMessage,
    boxVersions: fields.boxVersions,
    attachments: fields.attachments,
    boxAttachments: fields.boxAttachments,
    ...(fields.pointers.length > 0 && { pointers: fields.pointers }),
  };
}

/** What a snapshot saved for `item` gives back: the fields, and the prompt drafts in order. */
export function restoredFields(saved: EditorSnapshot, item: ItemDetail) {
  const references = new Set(item.references.map((ref) => ref.path));
  const promptHistory = savedPrompts(saved);
  const pages = promptPages(promptHistory);

  const {
    target,
    loop,
    zoom,
    media,
    tab,
    history,
    previewId,
    message,
    versions,
    boxMessage,
    boxVersions,
    attachments,
    boxAttachments,
  } = saved;

  return {
    promptHistory,
    waitingKeys: new Map(saved.storyWaiting),
    fields: {
      storyRequests: retainedRequests(new Map(saved.storyRequests), pages),
      storyPromptDrafts: pages,
      draftTokens: new Map(saved.draftTokens),
      storyPick: saved.storyPick,
      storyDrafts: new Map(saved.storyDrafts),
      outlineDrafts: new Map(saved.outlineDrafts),
      target,
      loop,
      zoom,
      media,
      tab: tab === "details" ? tab : "chat",
      history,
      message,
      versions,
      boxMessage,
      boxVersions,
      previewId:
        history && item.history.versions.some((v) => v.id === previewId) ? previewId : undefined,
      attachments: attachments.filter((path) => references.has(path)),
      boxAttachments: boxAttachments.filter((path) => references.has(path)),
      pointers: storedDraft(saved.pointers ?? []),
    },
  };
}
