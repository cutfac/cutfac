import { expect, spyOn, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { Learned, LearnedList } from "../web/src/api/library.ts";
import type { Live } from "../web/src/hooks.ts";
import { en } from "../web/src/i18n/en.tsx";
import { ko } from "../web/src/i18n/ko.tsx";
import { LiveState } from "../web/src/lib/live.ts";
import { testApiUrl } from "./boardApiLocation.ts";
import "./renderEnglish.ts";

const source: Learned = {
  id: "guide",
  dir: "learned/guide",
  doc: {
    kind: "file",
    title: "Studio guide",
    description: "",
    links: [],
    images: [],
    addedAt: "2026-11-01",
  },
  unread: true,
};

for (const [locale, t, saved, unread] of [
  ["en", en, /saved/i, /unread|not (?:yet )?read|hasn.*read|haven.*read|still to read/i],
  ["ko", ko, /저장/, /아직|안 읽|읽지 않|읽기 전/],
] as const) {
  test(`${locale}: onboarding and the empty board distinguish saved sources from completed reading`, async () => {
    const window = Object.getOwnPropertyDescriptor(globalThis, "window");
    const location = Object.getOwnPropertyDescriptor(globalThis, "location");
    const media = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");

    try {
      Object.assign(globalThis, {
        window: new EventTarget(),
        location: testApiUrl(),
        matchMedia: () => ({ matches: true }),
      });

      const i18n = await import("../web/src/i18n/index.ts");

      const hooks: {
        useLive: (
          key: string,
          load: () => Promise<LearnedList | never[]>,
        ) => Live<LearnedList | never[]>;
      } = await import("../web/src/hooks.ts");

      const { SampleStep } = await import("../web/src/components/onboarding/sample-step.tsx");
      const { EmptyBoard } = await import("../web/src/components/empty-board.tsx");
      using messages = spyOn(i18n, "useMessages");
      messages.mockReturnValue(t);
      using language = spyOn(i18n, "useLocale");
      language.mockReturnValue(locale);
      using live = spyOn(hooks, "useLive");

      function render(entry: Learned) {
        live.mockImplementation((key) => {
          const data = key === "learned" ? { learned: [entry] } : [];

          return { data, state: LiveState.Loaded({ data }), reload() {}, setData() {} };
        });

        return {
          sample: renderToStaticMarkup(createElement(SampleStep)),
          board: renderToStaticMarkup(createElement(EmptyBoard)),
        };
      }

      const known = t.board.known([source.doc.title]);
      const deferred = render(source);
      expect(deferred.sample).not.toContain(t.start.sample.read);
      expect(deferred.sample).not.toContain(t.start.sample.ready);
      expect(deferred.board).not.toContain(known);

      for (const html of [deferred.sample, deferred.board]) {
        expect(html).toMatch(saved);
        expect(html).toMatch(unread);
      }

      const read = render({ ...source, unread: false });
      expect(read.sample).toContain(t.start.sample.read);
      expect(read.sample).toContain(t.start.sample.ready);
      expect(read.board).toContain(known);
    } finally {
      if (window) Object.defineProperty(globalThis, "window", window);
      else Reflect.deleteProperty(globalThis, "window");

      if (location) Object.defineProperty(globalThis, "location", location);
      else Reflect.deleteProperty(globalThis, "location");

      if (media) Object.defineProperty(globalThis, "matchMedia", media);
      else Reflect.deleteProperty(globalThis, "matchMedia");
    }
  });
}
