import { Effect, Option } from "effect";

import { ITEM_FILE, isItemId, itemDir } from "./itemRead.ts";
import { Workspace } from "./workspace.ts";

/** The id as the item's folders are named on disk, when its item.yaml is reached through no link. */
export const itemOnDisk = Effect.fnUntraced(function* (id: string) {
  const ws = yield* Workspace;

  const file = yield* ws
    .onDisk(`${itemDir(ws, id)}/${ITEM_FILE}`)
    .pipe(Effect.orElseSucceed(() => Option.none<string>()));

  return Option.map(file, (named) =>
    named
      .split("/")
      .slice(-1 - id.split("/").length, -1)
      .join("/"),
  );
});

/**
 * The name an item's locks take: its folder's spelling on disk, so every case and Unicode form
 * macOS opens it by shares them, with or without item.yaml; the id as given when it names no
 * folder, or one reached through a link.
 */
export const lockName = Effect.fnUntraced(function* (id: string) {
  const ws = yield* Workspace;

  if (!isItemId(id)) return id;

  const folder = yield* ws
    .onDisk(itemDir(ws, id))
    .pipe(Effect.orElseSucceed(() => Option.none<string>()));

  return Option.match(folder, {
    onNone: () => id,
    onSome: (named) => named.split("/").slice(-id.split("/").length).join("/"),
  });
});
