import { describe, expect, test } from "bun:test";

import { handleLinkClick, type LinkClickEvent } from "../web/src/lib/link-click.ts";

interface Press {
  readonly button?: number;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
}

/** What one click on a sidebar link did, in order. */
function click(press: Press, options: { background?: boolean } = {}) {
  const done: string[] = [];

  const event: LinkClickEvent = {
    button: 0,
    ...press,
    preventDefault: () => {
      done.push("prevented");
    },
  };

  handleLinkClick(event, {
    openInBackground: options.background === false ? undefined : () => done.push("background"),
    navigate: () => done.push("navigate"),
    close: () => done.push("closed"),
  });

  return done;
}

describe("clicking a video in the sidebar", () => {
  test("a plain click navigates in this window, as before", () => {
    expect(click({ button: 0 })).toEqual(["closed"]);
  });

  test("⌘, Ctrl, Shift or Alt click opens the video in a background tab without switching", () => {
    for (const press of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
    ])
      expect(click({ button: 0, ...press })).toEqual(["prevented", "background"]);
  });

  test("a middle click opens a background tab and a right click stays a context menu", () => {
    expect(click({ button: 1 })).toEqual(["prevented", "background"]);
    expect(click({ button: 2 })).toEqual([]);
    expect(click({ button: 2, metaKey: true })).toEqual([]);
  });

  test("a modified click with no tab strip to put it in goes there in this window", () => {
    expect(click({ metaKey: true }, { background: false })).toEqual(["prevented", "navigate"]);
    expect(click({ button: 1 }, { background: false })).toEqual(["prevented", "navigate"]);
  });
});
