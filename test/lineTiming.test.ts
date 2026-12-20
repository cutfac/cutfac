import { expect, test } from "bun:test";

import { Option } from "effect";

import { lineOverrun, lineSeconds, voiceRate } from "../src/core/lineTiming.ts";

test("a single Hangul, kana or Han character switches the whole line to the slower pace", () => {
  expect(lineSeconds("Ready, set go!")).toBe(1);

  for (const character of ["가", "か", "カ", "字"]) {
    expect(lineSeconds(`Go, ${character}!`)).toBe(1);
  }
});

test("extra whitespace adds no time, but a word break and punctuation count", () => {
  expect(lineSeconds("  지금\n\t  출발!  ")).toBe(1);
});

test("only lines beyond the fastest read are flagged, before rounding the estimate", () => {
  expect(lineOverrun("가".repeat(98), 10)).toEqual(Option.none());
  expect(lineOverrun("가".repeat(99), 10)).toEqual(Option.none());
  expect(lineOverrun("가".repeat(100), 10)).toEqual(Option.some(16.7));
  expect(lineOverrun("가".repeat(10), 1.02)).toEqual(Option.none());
});

test("silence and invalid cut lengths never raise timing warnings", () => {
  expect(lineOverrun(" \n ", 1)).toEqual(Option.none());

  for (const seconds of [0, -1, NaN, Infinity]) {
    expect(lineOverrun("지금 출발!", seconds)).toEqual(Option.none());
  }
});

test("the preview speeds up to fit but never slows down or exceeds its cap", () => {
  expect(voiceRate("지금 출발!", 2)).toBe(1);
  expect(voiceRate("지금 출발!", 0.8)).toBe(1.25);
  expect(voiceRate("지금 출발!", 0.5)).toBe(1.65);
});
