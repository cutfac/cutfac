import { describe, expect, mock, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { AdoptionPreview } from "../src/core/adoptionSchema.ts";
import type { Concept } from "../src/core/storyboard.ts";
import { en } from "../web/src/i18n/en.tsx";
import { adoptWarnings } from "../web/src/lib/adopt.ts";
import { shotOf } from "./adoptionFixtures.ts";

mock.module("../web/src/i18n/index.ts", () => ({ useMessages: () => en }));

const { AdoptDialogBody, adoptChoices } =
  await import("../web/src/components/editor/adopt-dialog.tsx");

const noop = () => {};

const plan: Concept = {
  title: "Plan",
  why: "Why",
  shots: [
    { ...shotOf("s1", 1), purpose: "Open on the alley", visual: "Rainy alley" },
    { ...shotOf("s2", 1), purpose: "Moon lands on the sign", visual: "Moon" },
    { ...shotOf("s3", 1), purpose: "", visual: "The door opens" },
  ],
};

const choices = adoptChoices(plan, ["s3", "s1", "s2"]);

const cut = (shot: string, number: number, scene: number, start: number, end: number) => ({
  shot,
  number,
  scene,
  start,
  end,
  seconds: Number((end - start).toFixed(2)),
});

const preview = (fields: Partial<AdoptionPreview> = {}): AdoptionPreview => ({
  revision: "rev",
  cuts: [],
  blocked: [],
  shift: 0,
  moved: [],
  touched: [],
  sound: false,
  ...fields,
});

const whole = preview({
  cuts: [cut("s1", 1, 1, 0, 1), cut("s2", 2, 2, 1, 2), cut("s3", 3, 3, 2, 3)],
});

function renderBody(overrides: Partial<Parameters<typeof AdoptDialogBody>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(AdoptDialogBody, {
      choices,
      selected: ["s1", "s2", "s3"],
      preview: whole,
      loading: false,
      minutes: 3,
      applying: false,
      onToggle: noop,
      onApply: noop,
      onClose: noop,
      ...overrides,
    }),
  );
}

const checkboxes = (html: string) =>
  [...html.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map((match) => match[0]);

const buttons = (html: string) =>
  [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((match) => match[0]);

const applyButton = (html: string) =>
  buttons(html).find((button) => button.includes(`>${en.adopt.apply}<`))!;

describe("the apply-to-video dialog body", () => {
  test("lists the cuts in plan order with numbers and headlines, all checked, and enables Apply", () => {
    const html = renderBody();
    const boxes = checkboxes(html);

    expect(boxes).toHaveLength(3);
    expect(boxes.every((box) => box.includes('checked=""'))).toBe(true);
    expect(html).not.toMatch(/<h[12]\b/);

    const texts = [
      en.adopt.cut(1),
      "Open on the alley",
      en.adopt.cut(2),
      "Moon lands on the sign",
      en.adopt.cut(3),
      "The door opens",
    ];

    let previous = -1;

    for (const text of texts) {
      const index = html.indexOf(text);

      expect(index).toBeGreaterThan(previous);
      previous = index;
    }

    expect(applyButton(html)).not.toContain('disabled=""');
  });

  test("only checked cuts count, and picking none shows no estimate and disables Apply", () => {
    const subset = preview({ cuts: [cut("s2", 2, 2, 1, 2)] });
    const html = renderBody({ selected: ["s2"], preview: subset });
    const boxes = checkboxes(html);

    expect(boxes[0]).not.toContain('checked=""');
    expect(boxes[1]).toContain('checked=""');
    expect(html).toContain(en.adopt.remake(3));
    expect(applyButton(html)).not.toContain('disabled=""');

    const empty = renderBody({ selected: [], preview: subset });

    expect(empty).not.toContain(en.adopt.remake(3));
    expect(empty).toContain(en.adopt.pick);
    expect(applyButton(empty)).toContain('disabled=""');
  });

  test("the checking line is a status with a decorative spinner and Apply waits", () => {
    const html = renderBody({ selected: ["s2"], preview: whole, loading: true });

    expect(html).toMatch(/<p[^>]*role="status"[^>]*>[\s\S]*?Checking the cuts…[\s\S]*?<\/p>/);
    expect(html.match(/<svg\b[^>]*>/)?.[0]).toContain('aria-hidden="true"');
    expect(applyButton(html)).toContain('disabled=""');
  });

  test("blocked cuts show the warning and disable Apply", () => {
    const blocked = preview({
      cuts: [cut("s1", 1, 1, 0, 1)],
      blocked: [{ shot: "s2", number: 2, reason: "pieces" }],
    });

    const html = renderBody({ selected: ["s1", "s2"], preview: blocked });

    expect(html).toContain(adoptWarnings(blocked, en.adopt)[0]!);
    expect(applyButton(html)).toContain('disabled=""');
  });

  test("applying disables the cut checkboxes and both buttons", () => {
    const html = renderBody({ applying: true });

    expect(checkboxes(html).every((box) => box.includes('disabled=""'))).toBe(true);
    expect(buttons(html).every((button) => button.includes('disabled=""'))).toBe(true);
  });
});
