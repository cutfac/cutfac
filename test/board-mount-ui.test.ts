import { expect, spyOn, test } from "bun:test";

import { Schema } from "effect";
import { act, createElement as h, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import "./renderEnglish.ts";
import { mount, restorePointerDragHost, setupPointerDragHost } from "./itemPointerDragSupport.ts";

test("the chat viewport fades only when there are messages below", async () => {
  const primitive = await import("@shadcn/react/message-scroller");

  const { MessageScrollerProvider, MessageScroller, MessageScrollerViewport } =
    await import("../web/src/components/ui/message-scroller.tsx");

  const viewport = h(MessageScrollerProvider, {
    children: h(MessageScroller, null, h(MessageScrollerViewport)),
  });

  const html = renderToStaticMarkup(viewport);

  expect(html).toContain("message-scroller-viewport");
  expect(html).not.toContain("scroll-fade-b");
  using scrollable = spyOn(primitive, "useMessageScrollerScrollable");
  scrollable.mockReturnValue({ start: false, end: true });
  expect(renderToStaticMarkup(viewport)).toContain("scroll-fade-b");
});

async function workspaceEvents() {
  const events = await import("../web/src/api/events.ts");
  const listeners = new Set<Parameters<typeof events.onWorkspaceChange>[0]>();

  const changes = spyOn(events, "onWorkspaceChange").mockImplementation((listener) => {
    listeners.add(listener);

    return () => listeners.delete(listener);
  });

  return {
    notify: () =>
      act(async () => {
        for (const listener of listeners) listener(() => true);
      }),
    [Symbol.dispose]: () => changes.mockRestore(),
  };
}

test("Settings checks installed agents on entry but uses cached discovery for file changes", async () => {
  try {
    await setupPointerDragHost();
    const { Setup } = await import("../web/src/views/Setup.tsx");
    const page = await import("../web/src/components/page.tsx");
    using layout = spyOn(page, "Page");
    layout.mockReturnValue(h("main"));
    using changes = await workspaceEvents();
    using network = spyOn(globalThis, "fetch").mockReturnValue(new Promise<Response>(() => {}));
    await using view = await mount();
    await view.show(h(Setup));

    const requests = () =>
      network.mock.calls
        .map(([url]) => String(url).replace(/^https?:\/\/[^/]+/, ""))
        .filter((path) => path.startsWith("/api/agents"));

    expect(requests()).toEqual(["/api/agents?fresh=1"]);
    await changes.notify();
    expect(requests()).toEqual(["/api/agents?fresh=1", "/api/agents"]);
  } finally {
    restorePointerDragHost();
  }
});

test("the shell keeps its catalog through hydration and only opens editors for matching sessions", async () => {
  try {
    await setupPointerDragHost();
    location.hash = "#/item/intro";
    const { App } = await import("../web/src/App.tsx");
    const { EditorSessions } = await import("../web/src/lib/editor-sessions.ts");
    const hooks = await import("../web/src/hooks.ts");
    const sessions = await import("../web/src/components/editor/session.tsx");
    const pointers = await import("../web/src/components/item-pointer-provider.tsx");
    using route = spyOn(hooks, "useHashRoute");
    route.mockReturnValue(["item", "intro"]);
    using hydrated = spyOn(sessions, "useEditorSessions");
    hydrated.mockReturnValue(new EditorSessions());

    using sidebar = spyOn(
      await import("../web/src/components/ui/sidebar-provider.tsx"),
      "SidebarProvider",
    );

    sidebar.mockImplementation(({ children }) => h(Fragment, null, children));
    using nav = spyOn(await import("../web/src/components/app-sidebar.tsx"), "AppSidebar");
    nav.mockImplementation(function Catalog() {
      pointers.usePointerItems();

      return h("nav", { role: "navigation" });
    });

    using palette = spyOn(
      await import("../web/src/components/command-palette.tsx"),
      "CommandPalette",
    );

    palette.mockReturnValue(h(Fragment));

    using notice = spyOn(
      await import("../web/src/components/announcement-dialog.tsx"),
      "AnnouncementDialog",
    );

    notice.mockReturnValue(h(Fragment));
    using title = spyOn(await import("../web/src/components/title-bar.tsx"), "TitleBar");
    title.mockImplementation(({ lead, children }) => h(Fragment, null, lead, children));
    using tabs = spyOn(await import("../web/src/components/editor/tab-bar.tsx"), "EditorTabs");
    tabs.mockReturnValue(h("header", { role: "tablist" }));
    using editor = spyOn(sessions, "EditorSessionScope");
    editor.mockReturnValue(h("article", { role: "article" }));
    using changes = await workspaceEvents();
    const { api, WorkspaceInfo } = await import("../web/src/api.ts");
    const first = Promise.withResolvers<typeof WorkspaceInfo.Type>();

    const workspace = (root: string) =>
      Schema.decodeSync(WorkspaceInfo)({
        name: root,
        root,
        config: { name: root },
        formats: [],
        openFeedback: 0,
      });

    using load = spyOn(api, "workspace");
    load.mockReturnValueOnce(first.promise).mockResolvedValue(workspace("b"));
    using network = spyOn(globalThis, "fetch");
    network.mockReturnValue(new Promise<Response>(() => {}));
    await using view = await mount();
    const navigation = () => view.host.querySelector('[role="navigation"]');

    const editorParts = () =>
      ["tablist", "article"].map((role) => view.host.querySelector(`[role="${role}"]`) !== null);

    await view.show(h(App));
    const catalog = navigation();
    expect(catalog).not.toBeNull();
    await act(async () => first.resolve(workspace("a")));
    expect(navigation()).toBe(catalog);
    expect(editorParts()).toEqual([false, false]);
    hydrated.mockReturnValue(new EditorSessions("a"));
    await view.show(h(App));
    expect(editorParts()).toEqual([true, true]);
    await changes.notify();
    expect(navigation()).not.toBeNull();
    expect(navigation()).not.toBe(catalog);
    expect(editorParts()).toEqual([false, false]);
  } finally {
    restorePointerDragHost();
  }
});

test("returning to the board retries a failed catalog once without retrying in place", async () => {
  try {
    await setupPointerDragHost();
    const { Board } = await import("../web/src/views/Board.tsx");
    const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");
    const { api } = await import("../web/src/api.ts");
    const events = await import("../web/src/api/events.ts");
    using changes = spyOn(events, "onWorkspaceChange");
    changes.mockReturnValue(() => {});
    using formats = spyOn(api, "formats");
    formats.mockResolvedValue([]);
    using items = spyOn(api, "items").mockRejectedValue(new Error("Unavailable"));
    await using view = await mount();

    const show = (visible: boolean) =>
      view.show(h(ItemPointerProvider, { children: visible ? h(Board) : null }));

    await show(true);
    expect(items).toHaveBeenCalledTimes(1);
    await show(false);
    await show(true);
    expect(items).toHaveBeenCalledTimes(2);
  } finally {
    restorePointerDragHost();
  }
});

test("opening the palette on the board reuses the pointer catalog request", async () => {
  try {
    await setupPointerDragHost();
    const { Board } = await import("../web/src/views/Board.tsx");
    const { CommandPalette } = await import("../web/src/components/command-palette.tsx");
    const { ItemPointerProvider } = await import("../web/src/components/item-pointer-provider.tsx");
    const { openPalette } = await import("../web/src/lib/app-commands.ts");
    const command = await import("../web/src/components/ui/command.tsx");
    const sidebar = await import("../web/src/components/ui/sidebar-provider.tsx");
    const events = await import("../web/src/api/events.ts");
    const { api } = await import("../web/src/api.ts");
    using changes = spyOn(events, "onWorkspaceChange");
    changes.mockReturnValue(() => {});
    using items = spyOn(api, "items").mockReturnValue(new Promise(() => {}));
    using formats = spyOn(api, "formats");
    formats.mockResolvedValue([]);

    using side = spyOn(sidebar, "useSidebar");
    side.mockReturnValue({
      state: "expanded",
      open: true,
      openMobile: false,
      isMobile: false,
      setOpen() {},
      setOpenMobile() {},
      toggleSidebar() {},
    });

    using dialog = spyOn(command, "CommandDialog");
    dialog.mockImplementation(({ open, children }) => h(Fragment, null, open && children));

    using wrapper = spyOn(command, "Command");
    wrapper.mockImplementation(({ children }) => h(Fragment, null, children));

    using input = spyOn(command, "CommandInput").mockReturnValue(h("input"));
    using list = spyOn(command, "CommandList");
    list.mockReturnValue(h("div"));
    await using view = await mount();
    await view.show(
      h(ItemPointerProvider, {
        children: h(Fragment, null, h(Board), h(CommandPalette, { editing: undefined })),
      }),
    );
    await act(async () => openPalette());
    expect(input).toHaveBeenCalled();
    expect(items).toHaveBeenCalledTimes(1);
  } finally {
    restorePointerDragHost();
  }
});

test("ordinary agent checks share a request while discovery and recovery bypass the cache", async () => {
  try {
    await setupPointerDragHost();
    const { checkAgents, refreshAgentStatuses } = await import("../web/src/hooks.ts");

    using network = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([]));

    await Promise.all([checkAgents(), checkAgents(), checkAgents(true)]);
    await refreshAgentStatuses();
    expect(network.mock.calls.map(([url]) => String(url).replace(/^https?:\/\/[^/]+/, ""))).toEqual(
      ["/api/agents", "/api/agents?fresh=1", "/api/agents?fresh=1"],
    );
  } finally {
    restorePointerDragHost();
  }
});
