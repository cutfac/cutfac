import { afterAll, beforeAll, expect, test } from "bun:test";

import { TEST_API_SEARCH } from "./boardApiLocation.ts";
import { itemWith } from "./boardRequests.ts";
import { board, installFakeWindow, main } from "./canvasWindowDom.ts";

const markerWindow = new EventTarget();

const markerLocation = { search: TEST_API_SEARCH };

let originalWindow: PropertyDescriptor | undefined;

let originalLocation: PropertyDescriptor | undefined;

beforeAll(() => {
  originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "window", {
    value: markerWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "location", {
    value: markerLocation,
    configurable: true,
    writable: true,
  });
});

installFakeWindow();

afterAll(() => {
  try {
    expect(Object.getOwnPropertyDescriptor(globalThis, "window")?.value).toBe(markerWindow);
    expect(Object.getOwnPropertyDescriptor(globalThis, "location")?.value).toBe(markerLocation);
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");

    if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
    else Reflect.deleteProperty(globalThis, "location");
  }
});

test("the fake window and location are in place while tests run", () => {
  expect(Object.getOwnPropertyDescriptor(globalThis, "window")?.value).toBe(main);

  const location = Object.getOwnPropertyDescriptor(globalThis, "location")?.value;

  expect(location).not.toBe(markerLocation);
  expect(location).toEqual({ search: TEST_API_SEARCH });
});

test("a board mounts in the main document and unmount removes its host", async () => {
  const before = main.document.body.childNodes.length;
  const { unmount } = await board(itemWith([]));

  try {
    expect(main.document.body.childNodes).toHaveLength(before + 1);
  } finally {
    await unmount();
  }

  expect(main.document.body.childNodes).toHaveLength(before);
});
