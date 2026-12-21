import { expect, test } from "bun:test";

import { lockedSourceRow } from "../web/src/components/editor/figures/source-row.ts";

const running = { version: undefined, parent: { id: "v7" } };

test("while a request has no version yet, only the row it was made from keeps locked pictures", () => {
  expect(lockedSourceRow(running, "v7")).toBe(true);
  expect(lockedSourceRow(running, "v3")).toBe(false);
});

test("once a page has its own version, or no base, read-only rows are canvas again", () => {
  expect(lockedSourceRow({ version: { id: "v8" }, parent: { id: "v7" } }, "v7")).toBe(false);
  expect(lockedSourceRow({ version: undefined, parent: undefined }, "v7")).toBe(false);
  expect(lockedSourceRow(running, undefined)).toBe(false);
});
