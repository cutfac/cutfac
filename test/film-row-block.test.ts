import { describe, expect, test } from "bun:test";

import {
  filmRowButtonView,
  type FilmRowBlockInput,
  type FilmRowButtonView,
  type FilmRowCopy,
} from "../web/src/components/editor/film-row-block.ts";
import { canvasEn } from "../web/src/i18n/canvas-en.ts";

const copy: FilmRowCopy = {
  hint: canvasEn.filmRowHint,
  working: canvasEn.filmRowWorking,
  busy: canvasEn.filmRowBusy,
  previewing: canvasEn.filmRowPreview,
  noFilm: canvasEn.filmRowNoFilm,
  noProduction: canvasEn.filmRowNoProduction,
};

const open: FilmRowBlockInput = {
  working: false,
  editing: false,
  merging: false,
  previewing: false,
  film: true,
  production: true,
};

describe("film row button view", () => {
  test("previewing disables the button with its own title and no spinner", () => {
    const view = filmRowButtonView({ ...open, previewing: true }, copy);

    expect(view).toEqual({ disabled: true, spinner: false, title: canvasEn.filmRowPreview });
    expect(view.title).not.toBe(canvasEn.filmRowBusy);
    expect(view.title).not.toBe(canvasEn.filmRowWorking);
  });

  const cases: ReadonlyArray<{
    name: string;
    flags: Partial<FilmRowBlockInput>;
    expected: FilmRowButtonView;
  }> = [
    {
      name: "editing disables the button as busy without a spinner",
      flags: { editing: true },
      expected: { disabled: true, spinner: false, title: canvasEn.filmRowBusy },
    },
    {
      name: "merging disables the button as busy without a spinner",
      flags: { merging: true },
      expected: { disabled: true, spinner: false, title: canvasEn.filmRowBusy },
    },
    {
      name: "working shows the spinner and the working title",
      flags: { working: true },
      expected: { disabled: true, spinner: true, title: canvasEn.filmRowWorking },
    },
    {
      name: "a missing film disables the button and names it",
      flags: { film: false },
      expected: { disabled: true, spinner: false, title: canvasEn.filmRowNoFilm },
    },
    {
      name: "a missing production disables the button and names it",
      flags: { production: false },
      expected: { disabled: true, spinner: false, title: canvasEn.filmRowNoProduction },
    },
    {
      name: "nothing in the way enables the button with the hint",
      flags: {},
      expected: { disabled: false, spinner: false, title: canvasEn.filmRowHint },
    },
  ];

  for (const entry of cases) {
    test(entry.name, () => {
      expect(filmRowButtonView({ ...open, ...entry.flags }, copy)).toEqual(entry.expected);
    });
  }
});
