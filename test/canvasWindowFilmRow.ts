/** A video with a production behind it, and probes for New row from the video, for tests. */
import { spyOn } from "bun:test";

import { Schema } from "effect";
import { act, createElement } from "react";

import { defineVideo, type LiveComposition } from "../src/core/composition.ts";
import { FilmRowRequest } from "../src/core/filmRowSchema.ts";
import type { Planning, PlanVersion } from "../src/core/planning.ts";
import type { Feedback, ItemDetail } from "../web/src/api.ts";
import type { CanvasDetach } from "../web/src/components/editor/canvas-window.tsx";
import { shotOf } from "./adoptionFixtures.ts";
import { board } from "./canvasWindowDom.ts";
import { episode } from "./editorTabsSupport.ts";

const at = "2026-12-01T00:00:00.000Z";

const plan = { title: "Door", why: "Open", shots: [shotOf("door", 1)] };

const request: Feedback = {
  id: "plan",
  at,
  author: "user",
  status: "resolved",
  body: "Plan the door scene",
  creative: { kind: "board" },
};

const made: Feedback = {
  id: "made",
  at,
  author: "user",
  status: "resolved",
  body: "Make the video",
  creative: { kind: "produce", parent: "plan", base: "v1", plan },
};

const version = (id: string, feedbackId: string): PlanVersion => ({
  id,
  feedbackId,
  index: 0,
  at,
  value: { kind: "board", plan },
});

const book = (...versions: PlanVersion[]): Planning => ({
  version: 1,
  created: at,
  current: "v1",
  versions,
  drafts: [],
});

const video = episode("film-row-video");

export const item: ItemDetail = {
  ...video,
  doc: { ...video.doc, feedback: [request, made] },
  planning: book(version("v1", "plan")),
};

/** The video with a planning request made after its production, whose page the canvas shows. */
export const replanned: ItemDetail = {
  ...item,
  doc: { ...item.doc, feedback: [request, made, { ...request, id: "later" }] },
  planning: { ...book(version("v1", "plan"), version("v2", "later")), current: "v2" },
};

export const live: LiveComposition = {
  film: defineVideo({
    version: 1,
    output: "Door.mp4",
    width: 640,
    height: 360,
    fps: { num: 30, den: 1 },
    scenes: [{ id: "door", frames: 30, background: "#c83232", layers: [] }],
  }),
  revision: "r1",
  assets: {},
  changes: [],
  published: false,
};

export const noop = () => {};

export const noLocks = { editing: false, history: false, preview: false, merging: false };

export async function filmRow(detach: CanvasDetach) {
  const { useDeriveFilmRow } = await import("../web/src/components/editor/film-row-button.tsx");
  const { CanvasDetachContext } = await import("../web/src/components/editor/canvas-window.tsx");
  const opened = await board(item);
  const seen: Array<ReturnType<typeof useDeriveFilmRow>> = [];

  function Probe() {
    seen.push(useDeriveFilmRow(item, { live }));

    return null;
  }

  await opened.render(createElement(CanvasDetachContext, { value: detach }, createElement(Probe)));

  return { ...opened, latest: () => seen.at(-1)! };
}

/** The planning book once New row from the video saved its row, as version "film". */
const decodeRow = Schema.decodeUnknownSync(Schema.fromJsonString(FilmRowRequest));

export const beside = (reveal: () => void): CanvasDetach => ({
  detached: true,
  isDetached: () => true,
  open: noop,
  dock: noop,
  reveal,
});

export const asksFor = (input: Parameters<typeof fetch>[0], route: string) =>
  String(input).includes(`/api/item/${route}`);

export const rowSaved = (calls: ReadonlyArray<Parameters<typeof fetch>>) =>
  calls.some(([input]) => asksFor(input, "film-row"));

/** The server, answering everything but what `held` holds with nothing found. */
export function fakeServer(
  held: (input: Parameters<typeof fetch>[0]) => Promise<Response> | undefined,
) {
  const server = async (input: RequestInfo | URL) =>
    held(input) ?? new Response("{}", { status: 404 });

  return spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(server, { preconnect: fetch.preconnect }),
  );
}

interface FilmRowOpened {
  readonly latest: () => { readonly deriveRow: () => Promise<void> };
  readonly unmount: () => PromiseLike<void> | void;
}

/** New row from the video, its save held until `derive` lets it through. */
export async function heldFilmRow<O extends FilmRowOpened>(
  open: (reveal: () => void) => Promise<O>,
) {
  const { forgetFocusedRow } = await import("../web/src/components/editor/story-viewport.ts");
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  forgetFocusedRow(item.id);
  let reveals = 0;
  let saved = Promise.withResolvers<Response>();
  const fetched = fakeServer((input) => (asksFor(input, "film-row") ? saved.promise : undefined));
  const opened = await open(() => (reveals += 1));

  /** Runs New row, doing `meanwhile` once its save is on the way. */
  async function derive(meanwhile?: (row: Planning) => PromiseLike<void> | void) {
    saved = Promise.withResolvers<Response>();
    let done = Promise.resolve();

    act(() => {
      done = opened.latest().deriveRow();
    });

    while (!rowSaved(fetched.mock.calls)) await act(() => Promise.resolve());

    const post = fetched.mock.calls.find(([input]) => asksFor(input, "film-row"));
    const { row } = decodeRow(post?.[1]?.body);

    const planning: Planning = {
      ...book(
        ...itemStore(item.id).data!.planning!.versions.filter((v) => v.id !== "film"),
        version("film", "made"),
      ),
      canvas: { items: [{ ...row, kind: "row", version: "film" }] },
    };

    await meanwhile?.(planning);
    saved.resolve(Response.json({ planning, revision: "row" }));
    await act(() => done);
    fetched.mockClear();
  }

  return {
    ...opened,
    derive,
    reveals: () => reveals,
    close: async () => {
      fetched.mockRestore();
      await opened.unmount();
    },
  };
}
