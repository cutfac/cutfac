import { describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { Shot } from "../src/core/storyboard.ts";
import { ShotFields } from "../web/src/components/editor/shot-fields.tsx";
import { en } from "../web/src/i18n/en.tsx";
import { ko } from "../web/src/i18n/ko.tsx";

type Fields = Pick<Shot, "visual" | "line" | "purpose">;

const shot: Fields = {
  visual: "Rain on the alley",
  line: "Try again",
  purpose: "Show the failure",
};

const props = (messages: typeof en, source: Fields = shot) => ({
  shot: source,
  update: () => {},
  story: messages.story,
  strip: messages.strip,
});

const render = (messages: typeof en) =>
  renderToStaticMarkup(createElement(ShotFields, props(messages)));

const labels = (html: string) =>
  [...html.matchAll(/<label\b[^>]*>([^<]*)</g)].map((match) => match[1]);

const textareas = (html: string) => [...html.matchAll(/<textarea\b([^>]*)>([^<]*)<\/textarea>/g)];

const attribute = (attrs: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(attrs)?.[1];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const card = (html: string, name: string) =>
  new RegExp(`<section data-card="${name}">([\\s\\S]*?)<\\/section>`).exec(html)?.[1] ?? "";

const labelTargets = (html: string) =>
  [...html.matchAll(/<label\b([^>]*)>/g)].map((match) => attribute(match[1] ?? "", "for"));

const describedBy = (html: string) =>
  textareas(html)
    .map((field) => attribute(field[1] ?? "", "aria-describedby"))
    .filter((value): value is string => value !== undefined);

const ids = (html: string) => [...html.matchAll(/\bid="([^"]*)"/g)].map((match) => match[1] ?? "");

describe("shot edit fields", () => {
  const cases = [
    {
      language: "Korean",
      messages: ko,
      labels: ["화면", "대사·자막", "컷의 의도"],
      hint: "보이는 장면과 움직임, 들리는 소리",
    },
    {
      language: "English",
      messages: en,
      labels: ["Picture", "Dialogue or caption", "Shot purpose"],
      hint: "What we see and hear",
    },
  ];

  for (const { language, messages, labels: names, hint } of cases) {
    test(`${language}: the picture field comes first, with its hint`, () => {
      const html = render(messages);
      const fields = textareas(html);
      const attrs = fields.map((field) => field[1] ?? "");
      const values = fields.map((field) => field[2] ?? "");

      const hintId = new RegExp(`id="([^"]+)"[^>]*>${escape(hint)}<`).exec(html)?.[1];

      expect(labels(html)).toEqual(names);
      expect(values).toEqual([shot.visual, shot.line, shot.purpose]);
      expect(html).toContain(`>${hint}<`);
      expect(hintId).toBeDefined();
      expect(attribute(attrs[0]!, "aria-describedby")).toBe(hintId);
      expect(attribute(attrs[1]!, "aria-describedby")).toBeUndefined();
      expect(attribute(attrs[2]!, "aria-describedby")).toBeUndefined();
      expect(labelTargets(html)).toEqual(fields.map((field) => attribute(field[1]!, "id")));
    });
  }

  test("two cards keep their ids, label targets and hint references apart", () => {
    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement("section", { "data-card": "first" }, createElement(ShotFields, props(en))),
        createElement(
          "section",
          { "data-card": "second" },
          createElement(
            ShotFields,
            props(ko, { visual: "A second shot", line: "Again", purpose: "Compare" }),
          ),
        ),
      ),
    );

    const first = card(html, "first");
    const second = card(html, "second");
    const firstIds = ids(first);
    const secondIds = ids(second);
    const firstTargets = labelTargets(first);
    const secondTargets = labelTargets(second);
    const firstDescribed = describedBy(first);
    const secondDescribed = describedBy(second);

    expect(firstIds.length).toBeGreaterThan(0);
    expect(secondIds.length).toBeGreaterThan(0);
    expect(firstIds.filter((id) => secondIds.includes(id))).toEqual([]);
    expect(firstTargets).toHaveLength(3);
    expect(firstTargets.filter((target) => secondTargets.includes(target))).toEqual([]);
    expect(firstDescribed).toHaveLength(1);
    expect(secondDescribed).toHaveLength(1);
    expect(firstDescribed.filter((id) => secondDescribed.includes(id))).toEqual([]);
    expect(firstIds).toContain(firstDescribed[0]!);
    expect(secondIds).toContain(secondDescribed[0]!);

    for (const part of [first, second]) {
      const targets = labelTargets(part);
      const controls = textareas(part).map((field) => attribute(field[1] ?? "", "id"));

      expect(new Set(targets).size).toBe(targets.length);
      expect(targets).toEqual(controls);
    }
  });
});
