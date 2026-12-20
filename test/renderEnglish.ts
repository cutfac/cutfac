import { spyOn } from "bun:test";

import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { en } from "../web/src/i18n/en.tsx";

async function loadI18n() {
  const window = Object.getOwnPropertyDescriptor(globalThis, "window");
  const document = Object.getOwnPropertyDescriptor(globalThis, "document");
  const languages = Object.getOwnPropertyDescriptor(navigator, "languages");

  try {
    Object.assign(globalThis, { window: {}, document: { documentElement: {} } });
    Object.assign(navigator, { languages: ["en"] });

    return await import("../web/src/i18n/index.ts");
  } finally {
    if (window) Object.defineProperty(globalThis, "window", window);
    else Reflect.deleteProperty(globalThis, "window");

    if (document) Object.defineProperty(globalThis, "document", document);
    else Reflect.deleteProperty(globalThis, "document");

    if (languages) Object.defineProperty(navigator, "languages", languages);
    else Reflect.deleteProperty(navigator, "languages");
  }
}

const i18n = await loadI18n();

export function renderEnglish(node: ReactNode) {
  // The board's locale store has no server snapshot. Stub just the hook for this render.
  using messages = spyOn(i18n, "useMessages");
  messages.mockReturnValue(en);

  return renderToStaticMarkup(node);
}
