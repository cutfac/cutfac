import { expect, mock, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act, createElement } from "react";

import { en } from "../web/src/i18n/en.tsx";
import { artSrc, frameOf, shotOf } from "./adoptionFixtures.ts";
import { request } from "./boardRequests.ts";
import { board, type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";
import { live, noop } from "./canvasWindowFilmRow.ts";
import { episode } from "./editorTabsSupport.ts";

installFakeWindow();

function fields(root: FakeElement): FakeElement[] {
  return root.children.flatMap((node) => [node, ...fields(node)]);
}

const check = (frame: number) => ({
  revision: `style-${frame}`,
  current: [{ shot: "door", number: 1, by: "user", frame, state: "matches", layers: [] }],
  saved: null,
});

const source = episode("comparison");

const shot = { ...shotOf("door", 1), frame: frameOf("#000000", artSrc("a")) };

const made = request("made", 1, {
  media: live.film.output,
  creative: { kind: "produce", plan: { title: "Door", why: "Open", shots: [shot] } },
});

const filmItem = { ...source, doc: { ...source.doc, feedback: [made] } };

const doc = { ...live, id: source.id, dir: source.dir, published: false };

const selection = {
  start: 0,
  end: 1,
  cut: { production: made.id, number: 1, shot: "door", start: 0, end: 1 },
};

const key = () => dispatchEvent(Object.assign(new Event("keydown"), { code: "KeyB" }));

const empty = () => createElement("span");

for (const mode of ["merging", "previewing"]) {
  test(`the strip blocks compare shortcuts, double click and button while ${mode}`, async () => {
    const { StoryStrip } = await import("../web/src/components/editor/story-strip.tsx");
    const buttons = await import("../web/src/components/editor/film-row-button.tsx");
    using mocks = new DisposableStack();
    mocks.use(spyOn(buttons, "FilmRowButton")).mockImplementation(empty);
    const { session, render, unmount } = await board(filmItem);
    const host = main.document.body.children.at(-1)!;
    const onCompare = mock(noop);

    const show = (locked: boolean) =>
      render(
        createElement(StoryStrip, {
          item: filmItem,
          live: doc,
          filmError: undefined,
          player: session.player,
          target: selection,
          retarget: noop,
          editing: false,
          merging: locked && mode === "merging",
          previewing: locked && mode === "previewing",
          onCompare,
        }),
      );

    const button = () => host.textContent.includes(en.strip.compareCut(1));

    try {
      await show(false);
      key();
      expect(onCompare).toHaveBeenCalledTimes(1);
      expect(button()).toBeTrue();
      await show(true);
      key();
      const tile = fields(host).find((node) => node.getAttribute("aria-label") === "1")!;
      expect(tile).toBeDefined();
      const event = new Event("dblclick", { bubbles: true });
      Object.defineProperty(event, "target", { value: tile });
      await act(async () => {
        host.dispatchEvent(event);
      });
      expect({ calls: onCompare.mock.calls.length, button: button() }).toEqual({
        calls: 1,
        button: false,
      });
    } finally {
      await unmount();
    }
  });

  test(`a comparison closes and stays closed after ${mode}`, async () => {
    const { EditorStage } = await import("../web/src/components/editor/editor-stage.tsx");
    const { useClipEditing } = await import("../web/src/components/editor/use-clip-editing.ts");
    const { useVideoPreview } = await import("../web/src/lib/video-preview.ts");
    const { useVersionPreview } = await import("../web/src/components/editor/history.tsx");
    const strip = await import("../web/src/components/editor/story-strip.tsx");
    const compare = await import("../web/src/components/editor/cut-compare.tsx");
    const stage = await import("../web/src/components/editor/stage.tsx");
    const timeline = await import("../web/src/components/editor/timeline.tsx");
    const transport = await import("../web/src/components/editor/transport.tsx");
    const composition = await import("../web/src/components/editor/composition.tsx");
    using mocks = new DisposableStack();
    mocks.use(spyOn(composition, "CompositionBar")).mockImplementation(empty);
    mocks.use(spyOn(stage, "Stage")).mockImplementation(empty);
    mocks.use(spyOn(timeline, "Timeline")).mockImplementation(empty);
    mocks.use(spyOn(transport, "Transport")).mockImplementation(empty);
    using stripView = spyOn(strip, "StoryStrip").mockImplementation(empty);

    mocks
      .use(spyOn(compare, "CutCompare"))
      .mockImplementation(() => createElement("div", null, "Side by side"));

    const { session, render, unmount } = await board(filmItem);
    const { player } = session;
    const host = main.document.body.children.at(-1)!;
    const media = { kind: "video", name: doc.film.output, size: 1, mtime: 1 } as const;
    const version = { id: "past", media: media.name, file: "old.mp4", at: made.at, size: 1 };

    function Stage({ locked }: { locked: boolean }) {
      const view = useVersionPreview(filmItem, player, noop);

      return createElement(EditorStage, {
        item: filmItem,
        run: session.getRun(),
        running: false,
        player,
        live: doc,
        clips: useClipEditing(filmItem, doc, undefined, locked, noop),
        filmError: undefined,
        onFilm: noop,
        playback: useVideoPreview(source.id, undefined, player, undefined, false),
        media,
        rendered: undefined,
        ratio: undefined,
        video: true,
        videoSrc: undefined,
        versionView: { ...view, preview: locked && mode === "previewing" ? version : undefined },
        restoreVersion: async () => false,
        renderView: {
          render: undefined,
          shell: Option.none(),
          versions: [],
          dismiss: noop,
          stop: noop,
        },
        guide: { step: Option.none(), suggestion: undefined, sent: noop },
        pins: [],
        target: selection,
        ghost: undefined,
        loop: false,
        setLoop: noop,
        point: noop,
        clear: noop,
        retarget: noop,
        setMediaName: noop,
        reload: noop,
        editing: false,
        merging: locked && mode === "merging",
        focusComposer: noop,
        onAttach: noop,
        onPin: noop,
        ask: {
          item: filmItem,
          agent: "claude",
          statuses: undefined,
          steering: false,
          picks: { claude: {}, codex: {}, opencode: {}, antigravity: {}, queue: {} },
          files: { paths: [], uploading: 0, add: noop, attach: noop, detach: noop, clear: noop },
          onSend: async () => "kept" as const,
        },
      });
    }

    try {
      await render(createElement(Stage, { locked: false }));
      await act(() =>
        stripView.mock.calls.at(-1)![0].onCompare({ production: made.id, number: 1, shot }),
      );
      expect(host.textContent).toContain("Side by side");
      await render(createElement(Stage, { locked: true }));
      const during = host.textContent;
      await render(createElement(Stage, { locked: false }));
      expect([during, host.textContent].map((text) => text.includes("Side by side"))).toEqual([
        false,
        false,
      ]);
    } finally {
      await unmount();
    }
  });
}

test("a missing or still loading style check cannot save an unchecked representative frame", async () => {
  const { CutCompare } = await import("../web/src/components/editor/cut-compare.tsx");
  const item = episode("unavailable-check");
  const { session, render, unmount } = await board(item);
  const loading = Promise.withResolvers<Response>();

  const network = spyOn(globalThis, "fetch")
    .mockReturnValueOnce(loading.promise)
    .mockResolvedValue(Response.json(check(0)));

  try {
    await render(
      createElement(CutCompare, {
        item,
        player: session.player,
        film: live.film,
        revision: live.revision,
        production: "made",
        shot: shotOf("door", 1),
        number: 1,
        onClose: noop,
      }),
    );
    const host = main.document.body.children.at(-1)!;

    const button = fields(host).find(
      (node) => node.localName === "button" && node.textContent === en.strip.setRepresentative,
    )!;

    const click = async () => {
      const event = new Event("click", { bubbles: true });
      Object.defineProperty(event, "target", { value: button });
      await act(async () => {
        host.dispatchEvent(event);
      });
    };

    expect(button.hasAttribute("disabled")).toBeTrue();
    await click();
    await act(async () => loading.resolve(new Response(null, { status: 503 })));
    const disabled = button.hasAttribute("disabled");
    await click();
    expect({
      disabled,
      posts: network.mock.calls.filter(([, init]) => init?.method === "POST").length,
    }).toEqual({ disabled: true, posts: 0 });
  } finally {
    network.mockRestore();
    await unmount();
  }
});

test("a delayed first frame choice cannot replace the second representative frame", async () => {
  const { CutCompare } = await import("../web/src/components/editor/cut-compare.tsx");
  const item = episode("poster-frame");
  const { session, render, unmount } = await board(item);
  const first = Promise.withResolvers<Response>();
  const choices: number[] = [];

  const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/api/item?")) return Response.json(item);

    if (init?.method !== "POST") return Response.json(check(0));
    const { frame } = JSON.parse(String(init.body));
    choices.push(frame);

    return choices.length === 1 ? first.promise : Response.json(check(frame));
  };

  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: fetch.preconnect }),
  );

  try {
    await render(
      createElement(CutCompare, {
        item,
        player: session.player,
        film: live.film,
        revision: live.revision,
        production: "made",
        shot: shotOf("door", 1),
        number: 1,
        onClose: noop,
      }),
    );
    const host = main.document.body.children.at(-1)!;
    const slider = fields(host).find((node) => node.localName === "input")!;
    const button = fields(host).find((node) => node.textContent === en.strip.setRepresentative)!;
    Object.assign(slider, { type: "range", attachEvent: noop, detachEvent: noop });

    const dispatch = (target: FakeElement, name: string) =>
      act(async () => {
        const event = new Event(name, { bubbles: true });
        Object.defineProperty(event, "target", { value: target });
        host.dispatchEvent(event);
      });

    for (const value of ["5", "20"]) {
      await dispatch(slider, "focusin");
      Object.assign(slider, { value });
      await dispatch(slider, "keydown");
      await dispatch(slider, "focusout");
      await dispatch(button, "click");
    }

    await act(async () => first.resolve(Response.json(check(5))));
    expect(choices).toEqual([5, 20]);
    expect(host.textContent).toContain(en.strip.byUser);
    expect(host.textContent).not.toContain(en.strip.preview);
  } finally {
    network.mockRestore();
    await unmount();
  }
});

test("a frame choice sends the check, film and owner revisions it was chosen from", async () => {
  const { CutCompare } = await import("../web/src/components/editor/cut-compare.tsx");
  const item = episode("poster-frame");
  const { session, render, unmount } = await board(item);
  const bodies: unknown[] = [];

  const respond = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/api/item?")) return Response.json(item);

    if (init?.method !== "POST") return Response.json(check(0));
    const body = JSON.parse(String(init.body));
    bodies.push(body);

    return Response.json(check(body.frame));
  };

  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: fetch.preconnect }),
  );

  try {
    await render(
      createElement(CutCompare, {
        item,
        player: session.player,
        film: live.film,
        revision: live.revision,
        production: "made",
        shot: shotOf("door", 1),
        number: 1,
        onClose: noop,
      }),
    );
    await act(async () => {});
    const host = main.document.body.children.at(-1)!;
    const button = fields(host).find((node) => node.textContent === en.strip.setRepresentative)!;
    await act(async () => {
      const event = new Event("click", { bubbles: true });
      Object.defineProperty(event, "target", { value: button });
      host.dispatchEvent(event);
    });
    expect(bodies).toEqual([
      {
        production: "made",
        shot: "door",
        frame: 0,
        ifMatch: { owner: item.doc.created, style: "style-0", film: live.revision },
      },
    ]);
  } finally {
    network.mockRestore();
    await unmount();
  }
});
