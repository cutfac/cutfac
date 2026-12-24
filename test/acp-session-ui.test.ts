import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { RunMessage } from "../web/src/api.ts";
import { en } from "../web/src/i18n/en.tsx";
import type { Messages } from "../web/src/i18n/index.ts";
import { ko } from "../web/src/i18n/ko.tsx";
import {
  NO_RUN,
  reduceRun,
  reduceRunStream,
  runView,
  type LiveRun,
  type RunView,
} from "../web/src/lib/run.ts";
import { renderEnglish } from "./renderEnglish.ts";

const i18n = await import("../web/src/i18n/index.ts");

const { location, EventSource } = globalThis;

class FakeEventSource extends EventTarget {
  static opened: FakeEventSource;

  constructor() {
    super();
    FakeEventSource.opened = this;
  }

  close() {}
}

let RunReport: typeof import("../web/src/components/editor/run-report.tsx").RunReport;

let onAgentRun: typeof import("../web/src/api/events.ts").onAgentRun;

beforeAll(async () => {
  Object.assign(globalThis, {
    location: { search: "?api=http://cutfac.test" },
    EventSource: FakeEventSource,
  });

  const [report, stream] = await Promise.all([
    import("../web/src/components/editor/run-report.tsx"),
    import("../web/src/api/events.ts"),
  ]);

  RunReport = report.RunReport;
  onAgentRun = stream.onAgentRun;
});

afterAll(() => {
  if (location === undefined) Reflect.deleteProperty(globalThis, "location");
  else Object.assign(globalThis, { location });

  if (EventSource === undefined) Reflect.deleteProperty(globalThis, "EventSource");
  else Object.assign(globalThis, { EventSource });
});

const fold = (messages: ReadonlyArray<RunMessage>, run: LiveRun = NO_RUN): LiveRun =>
  messages.reduce(reduceRun, run);

const start: RunMessage = { type: "start", subject: "f1", agent: "opencode" };

const nextStart: RunMessage = { type: "start", subject: "f2", agent: "opencode" };

const spoke: RunMessage = { type: "text", text: "Checking." };

const firstSession: RunMessage = {
  type: "session",
  plan: { completed: 4, total: 9 },
  usage: { used: 146, size: 200 },
  mode: "architect",
  commands: ["compact", "review"],
};

const laterProgress: RunMessage = {
  type: "session",
  plan: { completed: 6, total: 9 },
  usage: { used: 164, size: 200 },
};

const fewerCommands: RunMessage = { type: "session", commands: ["review"] };

const laterMode: RunMessage = { type: "session", mode: "plan" };

const LONG_SUFFIX = "long-command-suffix-that-stays-out-of-the-report";

const LONG_COMMANDS = Array.from(
  { length: 64 },
  (_, index) => `command-${index + 1}-${LONG_SUFFIX}`,
);

function renderIn(dictionary: Messages, node: ReactNode): string {
  if (dictionary === en) return renderEnglish(node);

  using stub = spyOn(i18n, "useMessages");
  stub.mockReturnValue(dictionary);

  return renderToStaticMarkup(node);
}

const report = (dictionary: Messages, run: RunView) =>
  renderIn(dictionary, createElement(RunReport, { run, onStop: () => {} }));

type SessionPayload = {
  readonly type: "session";
  readonly commands: ReadonlyArray<string>;
  readonly description?: string;
};

function receiveSession(payload: SessionPayload): RunMessage {
  const heard: RunMessage[] = [];
  const stop = onAgentRun("catalog-item", (message) => heard.push(message));

  try {
    FakeEventSource.opened.dispatchEvent(
      new MessageEvent("agent", { data: JSON.stringify(payload) }),
    );
    const [message] = heard;

    if (message === undefined) throw new Error("the browser dropped the session event");

    return message;
  } finally {
    stop();
  }
}

const visibleText = (markup: string) =>
  markup
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-zA-Z#0-9]+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const controlsShowing = (markup: string, names: ReadonlyArray<string>) =>
  (markup.match(/<(?:button|a)\b[^>]*>[\s\S]*?<\/(?:button|a)>/g) ?? []).some((control) =>
    names.some((name) => visibleText(control).includes(name)),
  );

const sessionView = () => runView(undefined, Option.some(fold([start, firstSession])), true);

const nextTurnView = () =>
  runView(undefined, Option.some(fold([start, firstSession, nextStart])), true);

describe("a run's ACP session metadata in the browser", () => {
  test("the browser run stream decodes session deltas and drops raw command descriptions", () => {
    const heard: RunMessage[] = [];
    const stop = onAgentRun("session-item", (message) => heard.push(message));

    try {
      const source = FakeEventSource.opened;

      source.dispatchEvent(
        new MessageEvent("agent", {
          data: JSON.stringify({
            ...firstSession,
            description: "Private description",
          }),
        }),
      );
      source.dispatchEvent(
        new MessageEvent("agent", {
          data: JSON.stringify({
            type: "session",
            commands: [{ name: "compact", description: "Private description" }],
          }),
        }),
      );

      expect(heard).toEqual([firstSession]);
    } finally {
      stop();
    }
  });

  test("session deltas merge and replace fields without adding steps", () => {
    const first = fold([start, spoke, firstSession]);
    const progressed = fold([laterProgress, fewerCommands], first);
    expect(progressed.session).toEqual({
      plan: { completed: 6, total: 9 },
      usage: { used: 164, size: 200 },
      mode: "architect",
      commands: ["review"],
    });
    const shifted = fold([laterMode], progressed);
    const view = runView(undefined, Option.some(shifted), true);
    expect(view.session).toEqual({
      plan: { completed: 6, total: 9 },
      usage: { used: 164, size: 200 },
      mode: "plan",
      commands: ["review"],
    });
    expect(view.steps).toEqual([{ kind: "text", text: "Checking." }]);
  });

  test("a new start or a stream replay clears the turn before", () => {
    const before = fold([start, firstSession]);
    expect(before.session).toBeDefined();
    expect(reduceRun(before, nextStart).session).toBeUndefined();
    expect(reduceRun(before, { type: "run", subject: "f1" }).session).toBeUndefined();
    expect(reduceRunStream(before, "open").session).toBeUndefined();
  });

  for (const [language, dictionary] of [
    ["English", en],
    ["Korean", ko],
  ] as const) {
    test(`a running report shows the latest metadata quietly and not in the next turn (${language})`, () => {
      const markup = report(dictionary, sessionView());
      const text = visibleText(markup);

      expect(text).toMatch(/\b4\b/);
      expect(text).toMatch(/\b9\b/);
      expect(text).toMatch(language === "English" ? /73%\s+used/ : /73%\s*사용/);
      expect(text).not.toContain("27%");
      expect(text.toLowerCase()).toContain("architect");
      expect(text).toContain("compact");
      expect(text).toContain("review");
      expect(controlsShowing(markup, ["compact", "review"])).toBe(false);

      const next = visibleText(report(dictionary, nextTurnView()));
      expect(next).not.toMatch(/\b(?:4|9|73|27)\b/);
      expect(next.toLowerCase()).not.toContain("architect");
      expect(next).not.toContain("compact");
      expect(next).not.toContain("review");
    });

    test(`a long command catalog collapses to a localized summary (${language})`, () => {
      const decoded = receiveSession({
        type: "session",
        commands: LONG_COMMANDS,
        description: "Private description",
      });

      const run = runView(undefined, Option.some(fold([start, decoded])), true);
      const markup = report(dictionary, run);
      const text = visibleText(markup);
      const label = language === "English" ? "Commands" : "명령어";

      expect(text).toContain(label);
      expect(text).toMatch(/64\D{0,3}\+/);
      expect(text.length).toBeLessThan(300);
      expect(text).not.toContain(LONG_SUFFIX);
      expect(LONG_COMMANDS.some((name) => text.includes(name))).toBe(false);
      expect(text).not.toContain("Private description");
      expect(controlsShowing(markup, [label, "64", LONG_SUFFIX])).toBe(false);
    });
  }
});
