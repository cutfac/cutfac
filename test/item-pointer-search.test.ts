import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { createElement, createRef } from "react";

import type { ItemPointer, ItemSummary } from "../web/src/api.ts";
import { LiveState } from "../web/src/lib/live.ts";
import {
  mount,
  restorePointerDragHost,
  setupPointerDragHost,
  noop,
  pointer,
  video,
} from "./itemPointerDragSupport.ts";
import { renderEnglish } from "./renderEnglish.ts";

beforeAll(setupPointerDragHost);

afterAll(restorePointerDragHost);

test("instead of dragging, search done and archived namesakes and pick by keyboard, not IME Enter", async () => {
  const { ComposerBox } = await import("../web/src/components/editor/composer-box.tsx");
  const command = await import("../web/src/components/ui/command.tsx");
  using dialog = spyOn(command, "CommandDialog");
  const picked: ItemPointer[] = [];

  renderEnglish(
    createElement(ComposerBox, {
      scope: "whole",
      ideas: false,
      target: {},
      onClearTarget: noop,
      body: "",
      onBody: noop,
      onIdea: noop,
      placeholder: "",
      chips: null,
      pointerInput: {
        ownerId: "owner",
        pointers: [pointer],
        onAdd: (p) => picked.push(p),
        onRemove: noop,
      },
      onFiles: noop,
      ready: true,
      sending: false,
      onSend: noop,
      onStop: Option.none(),
      versions: 1,
      onVersions: noop,
      statuses: undefined,
      agent: "queue",
      picks: { codex: {}, claude: {}, opencode: {}, antigravity: {}, queue: {} },
      onPick: noop,
      inputRef: createRef<HTMLTextAreaElement>(),
    }),
  );

  // Open the composer's portal inline, with the actual command list and its keyboard handlers.
  const picker = dialog.mock.calls[0]?.[0];
  expect(picker?.title).toBe("Choose an existing video");
  const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");
  const hooks = await import("../web/src/hooks.ts");
  using live = spyOn(hooks, "useLive");
  const history = await import("../web/src/components/editor/history-preview.tsx");
  using near = spyOn(history, "useNearView");
  near.mockReturnValue(false);
  const media = [{ kind: "video", name: "raw.mp4", size: 5, mtime: 2 }] as const;

  const data: ItemSummary[] = [
    video,
    { ...video, id: "owner" },
    { ...video, id: "partial", title: "여르미의 하루" },
    { ...video, id: "diary", title: "여름 일기" },
    { ...video, media, id: "ready", hasComposition: true },
    { ...video, media, id: "saved", status: "archived" },
  ];

  live.mockReturnValue({ state: LiveState.Loaded({ data }), data, reload: noop, setData: noop });
  await using board = await mount();

  const options = () =>
    board.host.querySelectorAll('[role="option"]').map((row) => row.getAttribute("data-value"));

  async function find(value: string) {
    const scope = { key: value, children: picker!.children };
    await board.show(createElement(ItemPointerProvider, scope));
    await board.host.search(value);
  }

  await find("여르");
  expect(options()).toEqual(["partial"]);
  const input = board.host.querySelector('[role="combobox"]')!;
  const { timeStamp } = await board.host.key("Enter", 229, true);
  expect(picked).toEqual([]);
  input.value = "여름";
  await board.host.dispatch(new Event("compositionend", { bubbles: true }), input);
  await board.host.key("Enter", 13, false, "keyup", timeStamp);
  expect(options()).toEqual(["diary"]);
  await board.host.key("Enter", 13, false, "keydown", timeStamp);
  expect(picked).toEqual([]);
  await board.host.key("Enter", 13);
  expect(picked.map((p) => p.item.id)).toEqual(["diary"]);

  await find("겨울");
  expect(options()).toEqual(["ready", "saved"]);
  const eager = board.host.querySelectorAll('[preload="metadata"]').length;
  await board.host.key("ArrowDown", 40);
  await board.host.key("Enter", 13, true);
  expect(picked.map((p) => p.item.id)).toEqual(["diary"]);
  await board.host.key("Enter", 13);
  expect(picked.map((p) => p.item.id)).toEqual(["diary", "saved"]);
  near.mockReturnValue(true);
  await find("ready");

  const raw = board.host
    .querySelectorAll("[src]")
    .some((node) => node.getAttribute("src")?.includes("raw.mp4"));

  const state = LiveState.Failed({ error: "offline", last: Option.some(data) });
  live.mockReturnValue({ state, data, reload: noop, setData: noop });
  await find("READY");
  expect({ eager, raw, options: options() }).toEqual({ eager: 0, raw: false, options: ["ready"] });
  await board.host.key("Enter", 13);
  expect(picked.map((p) => p.item.id)).toEqual(["diary", "saved", "ready"]);
});
