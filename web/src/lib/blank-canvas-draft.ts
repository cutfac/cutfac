import type { ItemDetail, ItemPointer } from "../api.ts";
import type { EditorSession } from "./editor-session.ts";
import { addDraftPointer, requestPointers } from "./pointer-draft.ts";
import { releaseParts } from "./pointer-frames.ts";

export interface BlankCanvasDraft {
  readonly message: string;
  readonly pointers: ReadonlyArray<ItemPointer>;
  readonly attachments?: ReadonlyArray<string> | undefined;
}

const drafts = new Map<string, BlankCanvasDraft>();

const editorItems = new Set<string>();

const itemKey = (item: ItemDetail) => `${item.id}:${item.doc.created ?? ""}`;

export function keepEditorLanding(item: ItemDetail): void {
  editorItems.add(itemKey(item));
}

export function keepsEditorLanding(item: ItemDetail): boolean {
  return editorItems.has(itemKey(item));
}

export function clearEditorLanding(item: ItemDetail): void {
  editorItems.delete(itemKey(item));
}

/** Leaves New video's unsent prompt and attached videos for the blank canvas `itemId` opens. */
export function handBlankCanvasDraft(itemId: string, draft: BlankCanvasDraft): void {
  if (draft.message === "" && draft.pointers.length === 0 && !draft.attachments?.length) return;

  drafts.set(itemId, draft);
}

/** Moves a handed blank canvas draft into `session`, once, keeping the videos attached to it. */
export function takeBlankCanvasDraft(itemId: string, session: EditorSession): void {
  const draft = drafts.get(itemId);

  if (draft === undefined) return;
  drafts.delete(itemId);

  if (draft.message !== "" && session.get("message") === "") session.set("message", draft.message);

  const attachments = draft.attachments ?? [];

  const currentAttachments = session.get("attachments");

  const nextAttachments = [
    ...currentAttachments,
    ...attachments.filter((path) => !currentAttachments.includes(path)),
  ];

  if (nextAttachments.length !== currentAttachments.length)
    session.set("attachments", nextAttachments);

  if (draft.pointers.length === 0) return;

  const current = session.get("pointers");

  const next = draft.pointers.reduce(
    (pointers, pointer) => addDraftPointer(pointers, pointer, crypto.randomUUID()),
    current,
  );

  releaseParts(draft.pointers, requestPointers(next));
  session.set("pointers", next);
}

export function clearBlankCanvasDrafts(): void {
  drafts.clear();
  editorItems.clear();
}
