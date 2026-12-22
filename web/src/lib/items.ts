import { toast } from "sonner";

import { api, type ItemSummary, type Status } from "../api.ts";
import { desktop } from "../desktop.ts";
import type { Live } from "../hooks.ts";
import type { Messages } from "../i18n/index.ts";
import { saveDetails } from "./item-details.ts";
import { StaleWrite } from "./item-store.ts";
import { sendFailed } from "./notify.ts";

/** Move a video to another column of the board. Resolves whether it moved. */
export const moveItem = (item: ItemSummary, status: Status) =>
  saveDetails(item, { status }).then(
    (saved) => !!saved,
    (cause: unknown) => {
      sendFailed(cause);

      return false;
    },
  );

/**
 * Move videos to another column at once; the list loads again from the files if one fails. Those
 * already there stay put.
 */
export function moveItems(
  live: Pick<Live<ReadonlyArray<ItemSummary>>, "data" | "setData" | "reload">,
  moving: readonly ItemSummary[],
  status: Status,
) {
  const ids = new Set(moving.flatMap((i) => (i.status === status ? [] : [i.id])));

  if (live.data === undefined || ids.size === 0) return;

  live.setData(live.data.map((i) => (ids.has(i.id) ? { ...i, status, updatedAt: Date.now() } : i)));
  void Promise.all(
    moving.flatMap((item) => (ids.has(item.id) ? [moveItem(item, status)] : [])),
  ).then((moved) => {
    if (moved.includes(false)) live.reload();
  });
}

async function saveAll<A>(writes: readonly Promise<A>[]) {
  const results = await Promise.allSettled(writes);
  let stale: StaleWrite | undefined;

  const saved = results.flatMap((result) => {
    if (result.status === "rejected") {
      if (result.reason instanceof StaleWrite) stale = result.reason;
      else sendFailed(result.reason);

      return [];
    }

    return [result.value];
  });

  if (stale) sendFailed(stale);

  return saved;
}

/** Archive videos, with a toast that puts them back where they were. */
export async function archiveItems(items: readonly ItemSummary[], t: Messages) {
  const results = await saveAll(
    items.map(async (item) => ({ item, saved: await saveDetails(item, { status: "archived" }) })),
  );

  const archived = results.flatMap(({ item, saved }) =>
    saved?.doc.status === "archived" ? [{ item, saved }] : [],
  );

  if (!archived.length) return;
  toast.success(t.itemActions.archived(archived.map(({ item }) => item.title)), {
    action: {
      label: t.itemActions.undo,
      onClick: () =>
        void saveAll(
          archived.map(({ item, saved }) => saveDetails(saved, { status: item.status })),
        ),
    },
  });
}

/** Show a video's folder in Finder or Explorer; the desktop app only. */
export const revealItem = (item: ItemSummary) =>
  api
    .workspace()
    .then((ws) => desktop?.revealPath(`${ws.root}/${item.dir}`))
    .catch(sendFailed);
