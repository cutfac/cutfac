import { Option, Schema } from "effect";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";

import { LiveComposition } from "../../../src/core/composition.ts";
import { fileUrl, q, request, send, StaleRevisionError } from "../api/client.ts";
import { desktop } from "../desktop.ts";
import { messages } from "../i18n/index.ts";
import { deliver, type ExportSource } from "./deliver.ts";
import { createExportQueue, type ExportTarget } from "./exportQueue.ts";
import { filmStore } from "./film-store.ts";
import { itemStore, StaleWrite } from "./item-store.ts";
import { sendFailed } from "./notify.ts";

const Delivery = Schema.Struct({ file: Schema.NullOr(Schema.String) });

async function downloadFile(source: ExportSource, name: string, start: () => void) {
  if (desktop) {
    const result = await deliver(desktop, name, source, start);

    if (Option.isNone(result)) return false;

    const saved = result.value;
    const text = messages().render;
    toast.success(text.saved(saved.name), {
      action: { label: text.showInFinder, onClick: () => void saved.reveal().catch(sendFailed) },
    });

    return true;
  }

  const path = "path" in source ? source.path : await source.render();

  if (!path) return false;

  const link = document.createElement("a");
  link.href = fileUrl(path);
  link.download = name;
  link.click();
  toast.success(messages().render.saved(name));

  return true;
}

const queue = createExportQueue({
  chooseFirst: !!desktop,
  load: (id) => request(LiveComposition, "/api/item/composition" + q(id)),
  current: (id) => request(Schema.NullOr(LiveComposition), "/api/item/composition" + q(id)),
  render: async (id, revision, focus) => {
    try {
      const { file } = await send(Delivery, "POST", "/api/item/composition/download" + q(id), {
        revision,
        focus,
      });

      return file;
    } catch (cause) {
      if (!(cause instanceof StaleRevisionError)) throw cause;
      filmStore(id).reload();
      itemStore(id).reload();
      throw new StaleWrite();
    }
  },
  download: downloadFile,
});

export function useDownload(id: string | undefined) {
  const busy = useSyncExternalStore(queue.subscribe, () => queue.busy(id));

  function start(target: ExportTarget) {
    void queue.start(id, target).catch(sendFailed);
  }

  return { busy, start };
}
