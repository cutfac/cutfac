import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import {
  BOARD_URL,
  boardFile,
  boardPage,
  itemPage,
  ONBOARDING_STEPS,
  onboardingPage,
  onboardingStep,
  originOf,
} from "../electron/boardPages.ts";
import { routeOf } from "../web/src/lib/route.ts";

test("an update bypasses the cached board while keeping the origin and open video", () => {
  const base = "http://127.0.0.1:4317/";
  const hash = "#/item/a%20video";
  const page = new URL(boardPage(base, hash, "0.4.20"));

  expect(page.origin).toBe(new URL(base).origin);
  expect(page.hash).toBe(hash);
  page.hash = "";
  expect(page.href).not.toBe(base);
  expect(page.href).not.toBe(boardPage(base, "", "0.4.19"));
});

describe("itemPage", () => {
  test("keeps the origin and query and encodes the id the route decodes", () => {
    const id = "video one/한글";
    const current = "http://127.0.0.1:4317/?v=0.5.0&playback=abc#/board";
    const next = itemPage(current, id);

    expect(Option.isSome(next)).toBe(true);
    const url = new URL(Option.getOrThrow(next));

    expect(url.origin).toBe("http://127.0.0.1:4317");
    expect(url.search).toBe("?v=0.5.0&playback=abc");
    expect(url.hash).toBe(`#/item/${encodeURIComponent(id)}`);
    expect(routeOf(url.hash)).toEqual(["item", id]);
  });

  test("works on the board's own scheme", () => {
    const next = itemPage(`${BOARD_URL}?v=1#/board`, "a/b");

    expect(next).toEqual(Option.some(`${BOARD_URL}?v=1#/item/a%2Fb`));
    expect(Option.map(next, (url) => routeOf(new URL(url).hash))).toEqual(
      Option.some(["item", "a/b"]),
    );
  });

  test("has none when the video is already shown", () => {
    expect(itemPage("http://localhost:5173/?v=1#/item/a%2Fb", "a/b")).toEqual(Option.none());
  });

  test("has none for an empty, unparseable or non-app page", () => {
    for (const current of [
      "",
      "not a url",
      "about:blank",
      "file:///index.html",
      "https://example.com/",
    ]) {
      expect(itemPage(current, "a")).toEqual(Option.none());
    }
  });
});

describe("originOf", () => {
  test("keeps the board's own scheme apart from other pages", () => {
    expect(originOf(BOARD_URL)).toEqual(Option.some("cutfac://app"));
    expect(originOf(`${BOARD_URL}#/welcome`)).toEqual(Option.some("cutfac://app"));
    expect(originOf("cutfac://other/")).not.toEqual(originOf(BOARD_URL));
    expect(originOf("http://127.0.0.1:4317/#/board")).toEqual(Option.some("http://127.0.0.1:4317"));
  });

  test("has none for something that isn't a URL", () => {
    expect(originOf("not a url")).toEqual(Option.none());
  });
});

describe("boardFile", () => {
  const root = "/app/web/dist";

  test("serves index.html for a folder and the file otherwise", () => {
    expect(boardFile(root, BOARD_URL)).toEqual(Option.some(`${root}/index.html`));
    expect(boardFile(root, `${BOARD_URL}#/welcome/agent`)).toEqual(
      Option.some(`${root}/index.html`),
    );
    expect(boardFile(root, `${BOARD_URL}assets/index-abc.js`)).toEqual(
      Option.some(`${root}/assets/index-abc.js`),
    );
    expect(boardFile(root, `${BOARD_URL}assets/a%20b.png`)).toEqual(
      Option.some(`${root}/assets/a b.png`),
    );
  });

  test("never leaves the board's folder", () => {
    expect(boardFile(root, `${BOARD_URL}..%2F..%2Fetc%2Fpasswd`)).toEqual(Option.none());
    expect(boardFile(root, `${BOARD_URL}%2e%2e/%2e%2e/secret`)).toEqual(
      Option.some(`${root}/secret`),
    );
    expect(boardFile(root, `${BOARD_URL}%E0%A4%A`)).toEqual(Option.none());
  });
});

describe("onboarding pages", () => {
  test("each step's page leads back to the step", () => {
    for (const step of ONBOARDING_STEPS) {
      expect(onboardingStep(onboardingPage(step))).toEqual(Option.some(step));
    }
  });

  test("other pages aren't first-launch steps", () => {
    for (const hash of [
      "",
      "#/",
      "#/board",
      "#/start",
      "#/welcome/",
      "#/welcome/other",
      "#/welcome/welcome",
    ]) {
      expect(onboardingStep(hash)).toEqual(Option.none());
    }
  });
});
