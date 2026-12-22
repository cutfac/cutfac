import { Effect } from "effect";

import type { WorkspaceError } from "../src/core/errors.ts";
import { getItem } from "../src/core/items.ts";
import { Workspace, type WorkspaceService } from "../src/core/workspace.ts";

const filesIn = (
  ws: WorkspaceService,
  rel: string,
): Effect.Effect<ReadonlyArray<readonly [string, string]>, WorkspaceError> =>
  Effect.flatMap(ws.list(rel), (entries) =>
    Effect.map(
      Effect.forEach(entries, (entry) => {
        const path = `${rel}/${entry.name}`;

        return entry.dir
          ? filesIn(ws, path)
          : Effect.map(ws.digest(path), (digest) => [[path, digest] as const]);
      }),
      (lists) => lists.flat(),
    ),
  );

/**
 * Every file of an item with its byte digest: item.yaml, the plan, the film and its revisions, the
 * history. Equal before and after a refused write when the write changed nothing.
 */
export const itemFiles = (id: string) =>
  Effect.gen(function* () {
    const ws = yield* Workspace;
    const item = yield* getItem(id);

    return Object.fromEntries(yield* filesIn(ws, item.dir));
  });
