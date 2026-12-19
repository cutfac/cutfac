import { describe, expect, test } from "bun:test";

import { Option } from "effect";

import { cutRef } from "../web/src/lib/target.ts";

describe("cutRef", () => {
  test("keeps the other cuts of a range selection", () => {
    const target = {
      start: 1,
      end: 4,
      cut: {
        production: "prod",
        shot: "a",
        number: 2,
        rest: [{ shot: "c", number: 3 }],
        start: 1,
        end: 4,
      },
    };

    expect(cutRef(target)).toEqual(
      Option.some({
        production: "prod",
        shot: "a",
        number: 2,
        rest: [{ shot: "c", number: 3 }],
      }),
    );
  });

  test("keeps the piece of a single split cut selection", () => {
    const target = {
      start: 5,
      end: 6,
      cut: {
        production: "prod",
        shot: "b",
        number: 4,
        piece: { index: 1, count: 2 },
        start: 5,
        end: 6,
      },
    };

    expect(cutRef(target)).toEqual(
      Option.some({
        production: "prod",
        shot: "b",
        number: 4,
        piece: { index: 1, count: 2 },
      }),
    );
  });
});
