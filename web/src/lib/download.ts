import { Schema } from "effect";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";

import { frameAt, LiveComposition, totalFrames } from "../../../src/core/composition.ts";
import { fileUrl, q, request, send } from "../api/client.ts";
import type { ItemSummary } from "../api/items.ts";
import { desktop } from "../desktop.ts";
import { messages } from "../i18n/index.ts";
import { exportName } from "./exportName.ts";
import { sendFailed } from "./notify.ts";

const Delivery = Schema.Struct({ file: Schema.NullOr(Schema.String) });

const pending = new Set<string>();

const changes = new EventTarget();

function subscribe(listener: () => void) {
  changes.addEventListener("change", listener);

  return () => changes.removeEventListener("change", listener);
}

async function downloadFile(path: string, name: string) {
  if (desktop) return desktop.downloadFile(path, name);

  const link = document.createElement("a");
  link.href = fileUrl(path);
  link.download = name;
  link.click();

  return true;
}

interface ExportTarget {
  title: string;
  media: ItemSummary["media"];
  source: { path: string } | { doc: LiveComposition; time: number } | { latest: true };
  onSaved?: (output: string) => void;
}

/** Confirms the finished save under the name offered for it; the app already shows the saved copy. */
function confirmSaved(name: string) {
  const text = messages().render;

  if (desktop) toast.success(text.saved(name), { description: text.shownInFinder });
  else toast.success(text.saved(name));
}

async function save(id: string, { title, media, source, onSaved }: ExportTarget) {
  if ("path" in source) {
    const name = exportName(title, source.path, media.length > 1);

    if (await downloadFile(source.path, name)) {
      confirmSaved(name);
      onSaved?.(source.path);
    }

    return;
  }

  const endpoint = "/api/item/composition" + q(id);
  const doc = "doc" in source ? source.doc : await request(LiveComposition, endpoint);
  const { film, revision } = doc;

  const focus = Math.min(
    totalFrames(film) - 1,
    frameAt(film.fps, "time" in source ? source.time : 0),
  );

  const { file } = await send(Delivery, "POST", "/api/item/composition/download" + q(id), {
    revision,
    focus,
  });

  if (!file) return;

  const name = exportName(
    title,
    film.output,
    media.some((m) => m.name !== film.output),
  );

  if (!(await downloadFile(file, name))) return;
  confirmSaved(name);

  if (!onSaved) return;
  const current = await request(Schema.NullOr(LiveComposition), endpoint);

  if (current?.published && current.revision === revision) onSaved(film.output);
}

export function useDownload(id: string | undefined) {
  const busy = useSyncExternalStore(subscribe, () => id !== undefined && pending.has(id));

  function start(target: ExportTarget) {
    if (id === undefined || pending.has(id)) return;
    pending.add(id);
    changes.dispatchEvent(new Event("change"));
    void save(id, target)
      .catch(sendFailed)
      .finally(() => {
        pending.delete(id);
        changes.dispatchEvent(new Event("change"));
      });
  }

  return { busy, start };
}
