import { afterAll, beforeAll, expect, test } from "bun:test";

import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";

import {
  canvasCommands,
  subscribeCanvasCommands,
  useCanvasCommands,
  type CanvasCommand,
} from "../web/src/lib/canvas-commands.ts";

const { window } = globalThis;

beforeAll(() => {
  Object.assign(globalThis, {
    window: { HTMLIFrameElement: EventTarget, addEventListener() {} },
    IS_REACT_ACT_ENVIRONMENT: true,
  });
});

afterAll(() => {
  Object.assign(globalThis, { window });
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
});

function Source({ name, commands }: { name: string; commands: readonly CanvasCommand[] }) {
  useCanvasCommands(name, commands);

  return null;
}

function command(id: string, run: () => void, label = id): CanvasCommand {
  return { id, group: "add", label, run };
}

function mount() {
  const container: Pick<Document, "nodeType" | "addEventListener"> = {
    nodeType: 9,
    addEventListener() {},
  };

  // SAFETY: The sources render no DOM nodes; only React's root event setup needs a container.
  const root = createRoot(container as Document);

  return {
    render: (bar: readonly CanvasCommand[] | undefined, tools: readonly CanvasCommand[]) =>
      act(() =>
        root.render(
          createElement(
            Fragment,
            null,
            bar === undefined ? null : createElement(Source, { name: "bar", commands: bar }),
            createElement(Source, { name: "tools", commands: tools }),
          ),
        ),
      ),
    unmount: () => act(() => root.unmount()),
  };
}

test("canvas commands merge by source, run the latest closure, and leave with their source", async () => {
  const ran: string[] = [];
  const board = mount();

  await board.render([command("make", () => ran.push("make 1"))], [command("note", () => {})]);
  expect(canvasCommands().map(({ id }) => id)).toEqual(["make", "note"]);

  let notified = 0;
  const stop = subscribeCanvasCommands(() => notified++);

  await board.render([command("make", () => ran.push("make 2"))], [command("note", () => {})]);
  expect(notified).toBe(0);
  canvasCommands()[0]?.run();
  expect(ran).toEqual(["make 2"]);

  await board.render([command("make", () => {}, "Make again")], [command("note", () => {})]);
  expect(notified).toBe(1);
  expect(canvasCommands()[0]?.label).toBe("Make again");

  await board.render(undefined, [command("note", () => {})]);
  expect(canvasCommands().map(({ id }) => id)).toEqual(["note"]);

  await board.unmount();
  expect(canvasCommands()).toEqual([]);
  stop();
});
