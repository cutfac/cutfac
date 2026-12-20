import type { Messages } from "../i18n/index.ts";

type Copy = Messages["creative"];

export interface DraftStatusInput {
  readonly saving: boolean;
  readonly error: boolean;
  readonly dirty: boolean;
  readonly changed: number;
  readonly t: Copy;
}

export interface DraftStatus {
  readonly text: string;
  readonly action: string | undefined;
  readonly hint: string | undefined;
}

export function draftStatus({ saving, error, dirty, changed, t }: DraftStatusInput): DraftStatus {
  if (error) return { text: t.unsaved, action: undefined, hint: undefined };

  if (saving)
    return {
      text: t.saving,
      action: dirty ? t.saveVersion : undefined,
      hint: dirty ? t.saveVersionHint : undefined,
    };

  if (!dirty) return { text: t.saved, action: undefined, hint: undefined };

  return {
    text: changed > 0 ? t.editedCount(changed) : t.edited,
    action: t.saveVersion,
    hint: t.saveVersionHint,
  };
}
