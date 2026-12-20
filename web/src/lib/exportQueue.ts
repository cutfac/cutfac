import { frameAt, totalFrames, type LiveComposition } from "../../../src/core/composition.ts";
import type { ItemSummary } from "../api/items.ts";
import type { ExportSource } from "./deliver.ts";
import { exportName } from "./exportName.ts";

export interface ExportTarget {
  title: string;
  media: ItemSummary["media"];
  source: { path: string } | { doc: LiveComposition; time: number } | { latest: true };
  onSaved?: (output: string) => void;
}

interface ExportHost {
  chooseFirst: boolean;
  load: (id: string) => Promise<LiveComposition>;
  current: (id: string) => Promise<Pick<LiveComposition, "revision" | "published"> | null>;
  render: (id: string, revision: string, focus: number) => Promise<string | null>;
  download: (source: ExportSource, name: string, begin: () => void) => Promise<boolean>;
}

export function createExportQueue(host: ExportHost) {
  const pending = new Map<string, "choosing" | "busy">();
  const changes = new EventTarget();

  function subscribe(listener: () => void) {
    changes.addEventListener("change", listener);

    return () => changes.removeEventListener("change", listener);
  }

  const busy = (id: string | undefined) => id !== undefined && pending.get(id) === "busy";

  async function start(id: string | undefined, { title, media, source, onSaved }: ExportTarget) {
    if (id === undefined || pending.has(id)) return;

    const begin = () => {
      pending.set(id, "busy");
      changes.dispatchEvent(new Event("change"));
    };

    if (host.chooseFirst) pending.set(id, "choosing");
    else begin();

    try {
      if ("path" in source) {
        const name = exportName(title, source.path, media.length > 1);

        if (await host.download(source, name, begin)) onSaved?.(source.path);

        return;
      }

      const { film, revision } = "doc" in source ? source.doc : await host.load(id);

      const render = () =>
        host.render(
          id,
          revision,
          Math.min(totalFrames(film) - 1, frameAt(film.fps, "time" in source ? source.time : 0)),
        );

      const name = exportName(
        title,
        film.output,
        media.some((m) => m.name !== film.output),
      );

      if (!(await host.download({ render }, name, begin)) || !onSaved) return;

      const current = await host.current(id);

      if (current?.published && current.revision === revision) onSaved(film.output);
    } finally {
      pending.delete(id);
      changes.dispatchEvent(new Event("change"));
    }
  }

  return { busy, subscribe, start };
}
