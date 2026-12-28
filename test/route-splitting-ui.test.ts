import { beforeEach, expect, mock, spyOn, test } from "bun:test";

import { Schema } from "effect";
import { act, createElement as h, Fragment, lazy, StrictMode, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";

installFakeWindow();

beforeEach(() => {
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    writable: true,
    value: { search: location.search, hash: "", reload: mock(() => {}) },
  });
});

function elements(node: FakeElement): FakeElement[] {
  return [node, ...node.children.flatMap(elements)];
}

function hasAttribute(host: FakeElement, name: string, value: string) {
  return elements(host).some((node) => node.getAttribute(name) === value);
}

function findButton(host: FakeElement, label: string) {
  return (
    elements(host).find((node) => node.localName === "button" && node.textContent === label) ?? null
  );
}

async function click(host: FakeElement, target: FakeElement) {
  await act(async () => {
    const event = new Event("click", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    host.dispatchEvent(event);
  });
}

function mount() {
  const host = main.document.createElement("div");
  const container: Pick<Element, "nodeType"> = host;

  // SAFETY: React uses only the fake DOM node operations implemented by FakeElement.
  const root = createRoot(container as Element, { onCaughtError: () => {} });

  return {
    host,
    root,
    render: (node: ReactNode) => act(async () => root.render(node)),
    unmount: () => act(() => root.unmount()),
  };
}

test("cached loaders share one pending load and retry after a rejection", async () => {
  const { cached } = await import("../web/src/views/lazy-views.tsx");
  const pending = Promise.withResolvers<string>();
  let loads = 0;

  const shared = cached(() => {
    loads += 1;

    return pending.promise;
  });

  const first = shared();

  expect(shared()).toBe(first);
  expect(loads).toBe(1);
  pending.resolve("value");
  expect(await first).toBe("value");
  expect(shared()).toBe(first);
  expect(loads).toBe(1);

  const failed = Promise.withResolvers<string>();
  let attempts = 0;

  const failing = cached(() => {
    attempts += 1;

    if (attempts === 1) return failed.promise;

    return Promise.resolve("recovered");
  });

  const rejected = failing();

  const reason = rejected.then(
    () => new Error("expected the first load to reject"),
    (error: Error) => error,
  );

  expect(failing()).toBe(rejected);
  failed.reject(new Error("offline"));
  expect((await reason).message).toBe("offline");
  expect(await failing()).toBe("recovered");
  expect(attempts).toBe(2);
});

test("route preloaders warm only the matching view and ignore unknown or failed loads", async () => {
  const { createRoutePreloader } = await import("../web/src/views/lazy-views.tsx");
  const calls: string[] = [];

  const preload = createRoutePreloader({
    learn: () => {
      calls.push("learn");

      return Promise.resolve({});
    },
    fail: () => {
      calls.push("fail");

      return Promise.reject(new Error("offline"));
    },
  });

  preload("learn");
  expect(calls).toEqual(["learn"]);
  preload("missing");
  expect(calls).toEqual(["learn"]);
  preload("fail");
  expect(calls).toEqual(["learn", "fail"]);
});

test("a preloaded route shows its view on the first commit without a fallback", async () => {
  const { cached, lazyNamed, LazyRoute } = await import("../web/src/views/lazy-views.tsx");
  const load = mock(async () => ({ View: () => h("main", null, "Ready") }));
  const preload = cached(load);
  const Lazy = lazyNamed(preload, "View");
  await preload();
  const view = mount();

  try {
    await act(async () => {
      flushSync(() => view.root.render(h(LazyRoute, { resetKey: "warm", children: h(Lazy) })));
      expect(view.host.textContent).toBe("Ready");
      expect(hasAttribute(view.host, "aria-busy", "true")).toBe(false);
    });
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
  }
});

test("New Video is not ready until its draft can open in the editor synchronously", async () => {
  const { LazyItemView, LazyRoute, preloadNewVideo } =
    await import("../web/src/views/lazy-views.tsx");

  const { WorkspaceInfo } = await import("../web/src/api.ts");

  const workspace = Schema.decodeSync(WorkspaceInfo)({
    name: "test",
    root: "test",
    config: { name: "test" },
    formats: [],
    openFeedback: 0,
  });

  using editor = spyOn(await import("../web/src/views/ItemView.tsx"), "ItemView");
  editor.mockReturnValue(h("main", null, "Editor"));
  await preloadNewVideo();
  const view = mount();
  const children = h(LazyItemView, { id: "draft", workspace });

  try {
    await act(async () => {
      flushSync(() => view.root.render(h(LazyRoute, { resetKey: "draft", children })));
      expect(view.host.textContent).toBe("Editor");
    });
  } finally {
    await view.unmount();
  }
});

test("the board renders immediately while lazy routes show a quiet fallback until loaded", async () => {
  const { App } = await import("../web/src/App.tsx");
  const board = await import("../web/src/views/Board.tsx");
  const routes = await import("../web/src/views/lazy-views.tsx");
  using boardView = spyOn(board, "Board");
  using learnView = spyOn(routes, "LazyLearn");

  boardView.mockImplementation(() => h("section", { "data-board": "true" }));

  const chunk = Promise.withResolvers<{ Learn: () => ReactNode }>();
  const preload = routes.cached(() => chunk.promise);
  learnView.mockImplementation(routes.lazyNamed(preload, "Learn"));

  using sidebar = spyOn(
    await import("../web/src/components/ui/sidebar-provider.tsx"),
    "SidebarProvider",
  );

  sidebar.mockImplementation(({ children }) => h(Fragment, null, children));
  using nav = spyOn(await import("../web/src/components/app-sidebar.tsx"), "AppSidebar");

  nav.mockReturnValue(h("nav"));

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
  using changes = spyOn(await import("../web/src/api/events.ts"), "onWorkspaceChange");

  changes.mockReturnValue(() => {});
  using network = spyOn(globalThis, "fetch");

  network.mockReturnValue(new Promise<Response>(() => {}));
  const view = mount();

  location.hash = "#/board";

  try {
    const first = act(() => {
      flushSync(() => view.root.render(h(App)));
    });

    expect(hasAttribute(view.host, "data-board", "true")).toBe(true);
    expect(hasAttribute(view.host, "aria-busy", "true")).toBe(false);
    await first;

    location.hash = "#/learn";

    const route = act(() => {
      flushSync(() => {
        dispatchEvent(new Event("hashchange"));
      });
    });

    const fallback = elements(view.host).find((node) => node.getAttribute("aria-busy") === "true");

    expect(fallback).toBeDefined();
    expect(fallback?.getAttribute("class")).toContain("bg-background");
    expect(hasAttribute(view.host, "data-learn", "true")).toBe(false);
    await route;
    await act(async () => {
      chunk.resolve({ Learn: () => h("main", { "data-learn": "true" }) });
    });
    expect(hasAttribute(view.host, "data-learn", "true")).toBe(true);
    expect(hasAttribute(view.host, "aria-busy", "true")).toBe(false);
  } finally {
    await view.unmount();
  }
});

test.each(["route", "nested", "nested CSS"])(
  "a failed %s chunk shows the unreachable title and Retry reloads under StrictMode",
  async (kind) => {
    const { LazyRoute, lazyNamed } = await import("../web/src/views/lazy-views.tsx");
    let loads = 0;

    const reject = () => {
      loads += 1;

      if (kind === "nested CSS")
        return Promise.reject(
          new Error("Unable to preload CSS for http://cutfac.test/story-canvas.css"),
        );

      return Promise.reject(
        kind === "route"
          ? new Error("offline")
          : new TypeError(
              "Failed to fetch dynamically imported module: http://cutfac.test/story-canvas.js",
            ),
      );
    };

    const Lazy = kind === "route" ? lazyNamed(reject, "View") : lazy(reject);

    const view = mount();

    try {
      await view.render(
        h(
          StrictMode,
          null,
          h(LazyRoute, {
            resetKey: "learn/one",
            children: h(Lazy),
          }),
        ),
      );
      expect(view.host.textContent).toContain("Cannot reach the Cutfac server");
      expect(view.host.textContent).toContain("Retry");
      expect(view.host.textContent).not.toContain("Something went wrong");
      expect(loads).toBe(1);

      const retry = findButton(view.host, "Retry");

      expect(retry).not.toBeNull();

      if (retry === null) return;
      await click(view.host, retry);
      expect(location.reload).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  },
);

test("an ordinary view error uses the default title and recovers in place under StrictMode", async () => {
  const { LazyRoute, lazyNamed } = await import("../web/src/views/lazy-views.tsx");
  let broken = true;
  let loads = 0;

  const Lazy = lazyNamed(() => {
    loads += 1;

    return Promise.resolve({
      View: () => {
        if (broken) throw new TypeError("Failed to fetch");

        return h("section", { "data-recovered": "true" });
      },
    });
  }, "View");

  const view = mount();

  try {
    await view.render(
      h(
        StrictMode,
        null,
        h(LazyRoute, {
          resetKey: "learn/one",
          children: h(Lazy),
        }),
      ),
    );
    expect(view.host.textContent).toContain("Something went wrong");
    expect(view.host.textContent).not.toContain("Cannot reach the Cutfac server");
    expect(loads).toBe(1);

    broken = false;
    const retry = findButton(view.host, "Retry");

    expect(retry).not.toBeNull();

    if (retry === null) return;
    await click(view.host, retry);
    expect(view.host.textContent).not.toContain("Something went wrong");
    expect(hasAttribute(view.host, "data-recovered", "true")).toBe(true);
    expect(location.reload).not.toHaveBeenCalled();
    expect(loads).toBe(1);
  } finally {
    await view.unmount();
  }
});

test("leaving and returning to a failed lazy route retries after its reset key changes", async () => {
  const { LazyRoute, lazyNamed, cached } = await import("../web/src/views/lazy-views.tsx");
  let loads = 0;

  const preload = cached(async () => {
    loads += 1;

    if (loads === 1) throw new Error("offline");

    return { View: () => h("section", { "data-recovered": "true" }) };
  });

  const Lazy = lazyNamed(preload, "View");

  const view = mount();

  try {
    await view.render(h(LazyRoute, { resetKey: "learn/one", children: h(Lazy) }));
    expect(view.host.textContent).toContain("Cannot reach the Cutfac server");

    await view.render(
      h(LazyRoute, {
        resetKey: "board",
        children: h("div", { "data-board": "true" }),
      }),
    );
    expect(view.host.textContent).not.toContain("Cannot reach the Cutfac server");
    expect(hasAttribute(view.host, "data-board", "true")).toBe(true);

    await view.render(h(LazyRoute, { resetKey: "learn/one", children: h(Lazy) }));
    expect(loads).toBe(2);
    expect(hasAttribute(view.host, "data-recovered", "true")).toBe(true);
    expect(view.host.textContent).not.toContain("Cannot reach the Cutfac server");
    const recovered = view.host.children[0];
    await view.render(h(LazyRoute, { resetKey: "learn/one", children: h(Lazy) }));
    expect(view.host.children[0]).toBe(recovered);
    expect(loads).toBe(2);
  } finally {
    await view.unmount();
  }
});
