import { expect, test } from "bun:test";

import { changedRanges } from "../src/core/composition.ts";
import { caption, cut } from "./compositionTimingSupport.ts";

test("a shifted static caption changes only the two edges but a moving one also changes the overlap", () => {
  expect(changedRanges(cut([caption(90)]), cut([caption(105)]))).toEqual([
    { from: 90, until: 105 },
    { from: 180, until: 195 },
  ]);
  expect(
    changedRanges(cut([{ ...caption(90), toX: 42 }]), cut([{ ...caption(105), toX: 42 }])),
  ).toEqual([{ from: 90, until: 195 }]);
  expect(changedRanges(cut([caption(90)]), cut([caption(90, "B")]))).toEqual([
    { from: 90, until: 180 },
  ]);
});
