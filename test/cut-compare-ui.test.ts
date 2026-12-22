import { expect, spyOn, test } from "bun:test";

import { act, createElement } from "react";

import { en } from "../web/src/i18n/en.tsx";
import { shotOf } from "./adoptionFixtures.ts";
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
