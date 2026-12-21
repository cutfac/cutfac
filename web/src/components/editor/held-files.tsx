import { FileIcon, FileVideoIcon, FolderIcon, ImageIcon } from "lucide-react";
import { useState } from "react";

import type { DroppedFile } from "@/components/ui/dropzone";

import type { Upload } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { heldEntries, type HeldEntry } from "../../lib/attachments.ts";
import { FileChip } from "./attachments.tsx";

/** Files dropped, pasted or picked for a message not sent yet; they upload with it. */
export interface HeldFiles {
  readonly entries: ReadonlyArray<HeldEntry>;
  /** Every held file under its entry's name, to send with the message. */
  readonly uploads: ReadonlyArray<Upload>;
  add: (files: ReadonlyArray<DroppedFile>) => void;
  detach: (key: string) => void;
}

/** `kept` names what the folder the files go to already has, so a held file is named as it will be. */
export function useHeldFiles(kept: ReadonlyArray<string> = []): HeldFiles {
  const [entries, setEntries] = useState<ReadonlyArray<HeldEntry>>([]);

  return {
    entries,
    uploads: entries.flatMap((entry) => entry.uploads),
    add: (files) =>
      setEntries((current) => [
        ...current,
        ...heldEntries(files, [...kept, ...current.map((entry) => entry.name)]),
      ]),
    detach: (key) => setEntries((current) => current.filter((entry) => entry.key !== key)),
  };
}

interface HeldIconProps {
  entry: HeldEntry;
}

/** A folder, a picture, a video or any other file; held files have no thumbnail yet. */
function HeldIcon({ entry }: HeldIconProps) {
  const type = entry.uploads[0]?.file.type ?? "";

  if (entry.dir) return <FolderIcon data-icon="inline-start" />;

  if (type.startsWith("image/")) return <ImageIcon data-icon="inline-start" />;

  if (type.startsWith("video/")) return <FileVideoIcon data-icon="inline-start" />;

  return <FileIcon data-icon="inline-start" />;
}

interface HeldChipsProps {
  files: HeldFiles;
}

/** The files going with a message not sent yet, each with a way to take it off. */
export function HeldChips({ files }: HeldChipsProps) {
  const t = useMessages();

  if (files.entries.length === 0) return null;

  return (
    <ul className="flex flex-wrap gap-1.5">
      {files.entries.map((entry) => (
        <FileChip
          key={entry.key}
          icon={<HeldIcon entry={entry} />}
          label={entry.dir ? t.attachments.folder(entry.name, entry.uploads.length) : entry.name}
          title={entry.name}
          onDetach={() => files.detach(entry.key)}
        />
      ))}
    </ul>
  );
}
