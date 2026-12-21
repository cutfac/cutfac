import { spyOn } from "bun:test";

import { act, createElement, Fragment } from "react";

import type { Planning } from "../src/core/planning.ts";
import type { ItemDetail } from "../web/src/api.ts";
import { board } from "./canvasWindowDom.ts";
import { planningCanvas } from "./canvasWindowEditor.ts";
import { item, live, noop } from "./canvasWindowFilmRow.ts";
import { settle } from "./canvasWindowPlanning.ts";

export async function planningEditor(id: string, initialBook: Planning, film = false) {
  const { api } = await import("../web/src/api.ts");
  const { itemStore, useItemStore } = await import("../web/src/lib/item-store.ts");
  const { useDeriveFilmRow } = await import("../web/src/components/editor/film-row-button.tsx");
  const { Canvas, canvas } = await planningCanvas();
  const initial = { ...item, id, planning: initialBook };
  const opened = await board(initial);
  const store = itemStore(id, initial);
  let disk: ItemDetail = initial;
  const reads = spyOn(api, "item").mockImplementation(async () => disk);
  const rows: Array<ReturnType<typeof useDeriveFilmRow>> = [];

  function Row({ shown }: { shown: ItemDetail }) {
    rows.push(useDeriveFilmRow(shown, { live }));

    return null;
  }

  function Editor() {
    const { data } = useItemStore(id, opened.session);

    return data
      ? createElement(
          Fragment,
          null,
          createElement(Canvas, { shown: data, setData: noop }),
          film && createElement(Row, { shown: data }),
        )
      : null;
  }

  const open = async () => {
    await act(async () => {
      await opened.render(createElement(Editor));
    });
    await settle();
  };

  await open();

  return {
    api,
    store,
    reads,
    session: opened.session,
    canvas,
    row: () => rows.at(-1)!,
    disk: () => disk,
    serve: (planning: Planning, revision: string) => {
      disk = { ...disk, planning, revisions: { ...disk.revisions, planning: revision } };

      return { planning, revision };
    },
    remount: async () => {
      await opened.render(null);
      await open();
    },
    reload: () => act(() => store.refresh()),
    close: async () => {
      await opened.unmount();
      reads.mockRestore();
    },
  };
}
