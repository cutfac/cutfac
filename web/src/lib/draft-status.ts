import type { Messages } from "../i18n/index.ts";

type Copy = Messages["creative"];

export interface DraftStatusInput {
  readonly saving: boolean;
  readonly error: boolean;
  readonly dirty: boolean;
  readonly changed: number;
  readonly nextVersion: number;
  readonly t: Copy;
}

export interface DraftStatus {
  readonly text: string;
  readonly action: string | undefined;
  readonly hint: string | undefined;
}

export function saveVersionLabel(t: Copy, nextVersion: number) {
  return t.saveVersion(t.version(nextVersion));
}

export function draftStatus({
  saving,
  error,
  dirty,
  changed,
  nextVersion,
  t,
}: DraftStatusInput): DraftStatus {
  if (error) return { text: t.unsaved, action: undefined, hint: undefined };

  if (saving)
    return {
      text: t.saving,
      action: dirty ? saveVersionLabel(t, nextVersion) : undefined,
      hint: dirty ? t.saveVersionHint : undefined,
    };

  if (!dirty) return { text: t.saved, action: undefined, hint: undefined };

  return {
    text: changed > 0 ? t.editedCount(changed) : t.edited,
    action: saveVersionLabel(t, nextVersion),
    hint: t.saveVersionHint,
  };
}
