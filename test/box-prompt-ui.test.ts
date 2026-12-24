import { expect, spyOn, test } from "bun:test";

import { createElement, Fragment } from "react";

import type { BoxAsk } from "../web/src/components/editor/box-prompt.tsx";
import { en } from "../web/src/i18n/en.tsx";
import { testApiUrl } from "./boardApiLocation.ts";
import { itemWith } from "./boardRequests.ts";
import { renderEnglish } from "./renderEnglish.ts";

const noop = () => {};

async function loadPrompt() {
  const window = Object.getOwnPropertyDescriptor(globalThis, "window");
  const location = Object.getOwnPropertyDescriptor(globalThis, "location");

  try {
    Object.assign(globalThis, { window: new EventTarget(), location: testApiUrl() });

    return await import("../web/src/components/editor/box-prompt.tsx");
  } finally {
    if (window) Object.defineProperty(globalThis, "window", window);
    else Reflect.deleteProperty(globalThis, "window");

    if (location) Object.defineProperty(globalThis, "location", location);
    else Reflect.deleteProperty(globalThis, "location");
  }
}

const { BoxPrompt } = await loadPrompt();

const session = await import("../web/src/lib/editor-session.ts");

const followUp = await import("../web/src/lib/follow-up.ts");

const popover = await import("../web/src/components/ui/popover.tsx");

function render(agent: "codex" | "queue") {
  // Render the portal inline and read the editor stores without browser subscriptions.
  using content = spyOn(popover, "PopoverContent");
  content.mockImplementation(({ children }) => createElement(Fragment, null, children));
  using mode = spyOn(followUp, "useFollowUp");
  mode.mockReturnValue("steer");
  const editor = new session.EditorSession();
  editor.set("boxMessage", "Brighten this");
  using field = spyOn(session, "useSessionField");
  field.mockImplementation((key) => [editor.get(key), noop] as const);

  const ask: BoxAsk = {
    item: itemWith([]),
    agent,
    statuses: [
      {
        agent: "codex",
        installed: true,
        connected: true,
        models: [{ id: "picked", label: "GPT-B", efforts: [] }],
        efforts: [],
      },
    ],
    picks: { codex: { model: "picked" }, claude: {}, opencode: {}, antigravity: {}, queue: {} },
    steering: false,
    files: { paths: [], uploading: 0, add: noop, attach: noop, detach: noop, clear: noop },
    onSend: async () => "item",
  };

  return renderEnglish(
    createElement(BoxPrompt, { ask, open: true, onClose: noop, anchor: null, side: "left" }),
  );
}

test("the box prompt names the agent and picked model before Send only for real runs", () => {
  const copy = render("queue");
  expect(copy).toContain(en.boxPrompt.hint.copy);
  expect(copy).not.toContain(en.composer.queue);
  expect(copy).not.toContain("Codex");
  const run = render("codex");
  const target = run.indexOf(">Codex · GPT-B<");
  expect(target).toBeGreaterThan(-1);
  expect(run.indexOf(`aria-label="${en.boxPrompt.send}"`)).toBeGreaterThan(target);
});
