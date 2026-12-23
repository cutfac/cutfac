/** A DOM just big enough for React to render the editor and its canvas window, for tests. */
import { afterAll, beforeAll, beforeEach } from "bun:test";

import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { ItemDetail } from "../web/src/api.ts";
import { TEST_API_SEARCH } from "./boardApiLocation.ts";

const HTML = "http://www.w3.org/1999/xhtml";

export class FakeNode extends EventTarget {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];

  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
    public ownerDocument: FakeDocument | null,
  ) {
    super();
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null;
  }

  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes ?? [];

    return siblings[siblings.indexOf(this) + 1] ?? null;
  }

  get children() {
    return this.childNodes.filter((node) => node instanceof FakeElement);
  }

  get isConnected(): boolean {
    return this.parentNode === null ? this.nodeType === 9 : this.parentNode.isConnected;
  }

  get textContent(): string {
    return this.childNodes.map((node) => node.textContent).join("");
  }

  set textContent(text: string) {
    for (const node of this.childNodes) node.parentNode = null;
    this.childNodes = text === "" ? [] : [new FakeText(text, this.ownerDocument)];
  }

  appendChild<T extends FakeNode>(node: T) {
    return this.insertBefore(node, null);
  }

  insertBefore<T extends FakeNode>(node: T, before: FakeNode | null) {
    node.parentNode?.removeChild(node);
    const index = before === null ? this.childNodes.length : this.childNodes.indexOf(before);
    this.childNodes.splice(index, 0, node);
    node.parentNode = this;

    return node;
  }

  removeChild<T extends FakeNode>(node: T) {
    this.childNodes.splice(this.childNodes.indexOf(node), 1);
    node.parentNode = null;

    return node;
  }

  getRootNode(): FakeNode {
    return rootOf(this);
  }

  contains(node: FakeNode | null) {
    for (let at = node; at !== null; at = at.parentNode) if (at === this) return true;

    return false;
  }

  compareDocumentPosition(other: FakeNode) {
    const nodes = inOrder(rootOf(this));

    return nodes.indexOf(other) < nodes.indexOf(this) ? 2 : 4;
  }
}

const rootOf = (node: FakeNode): FakeNode =>
  node.parentNode === null ? node : rootOf(node.parentNode);

const inOrder = (node: FakeNode): FakeNode[] => [node, ...node.childNodes.flatMap(inOrder)];

class FakeText extends FakeNode {
  constructor(
    public nodeValue: string,
    owner: FakeDocument | null,
  ) {
    super(3, "#text", owner);
  }

  override get textContent() {
    return this.nodeValue;
  }

  override set textContent(text: string) {
    this.nodeValue = text;
  }
}

export class FakeElement extends FakeNode {
  readonly attributes = new Map<string, string>();
  readonly style = { setProperty() {}, removeProperty() {} };
  readonly clientWidth = 1200;
  readonly clientHeight = 800;

  constructor(
    readonly localName: string,
    owner: FakeDocument,
    readonly namespaceURI = HTML,
  ) {
    super(1, localName.toUpperCase(), owner);
  }

  get tagName() {
    return this.nodeName;
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string) {
    return this.attributes.has(name);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  getBoundingClientRect() {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  querySelector() {
    return null;
  }

  querySelectorAll() {
    return [];
  }

  getContext() {
    return null;
  }

  closest(selector: string) {
    return selector.split(",").some((part) => part.trim() === this.localName) ? this : null;
  }

  matches(selector: string) {
    return this.closest(selector) === this;
  }

  focus() {}

  remove() {
    this.parentNode?.removeChild(this);
  }

  append(...nodes: FakeNode[]) {
    for (const node of nodes) this.appendChild(node);
  }

  replaceChildren(text: string) {
    this.textContent = text;
  }
}

export class FakeDocument extends FakeNode {
  readonly documentElement: FakeElement;
  readonly head: FakeElement;
  readonly body: FakeElement;
  readonly adoptedStyleSheets: unknown[] = [];
  activeElement: FakeElement | null = null;
  defaultView: FakeWindow | null = null;
  focused = false;
  readonly commands: string[] = [];

  constructor() {
    super(9, "#document", null);
    this.documentElement = this.createElement("html");
    this.head = this.createElement("head");
    this.body = this.createElement("body");
    this.appendChild(this.documentElement);
    this.documentElement.append(this.head, this.body);
  }

  createElement(tag: string) {
    return new FakeElement(tag, this);
  }

  createElementNS(namespace: string, tag: string) {
    return new FakeElement(tag, this, namespace);
  }

  createTextNode(text: string) {
    return new FakeText(text, this);
  }

  hasFocus() {
    return this.focused;
  }

  execCommand(command: string) {
    this.commands.push(command);

    return true;
  }

  querySelector() {
    return null;
  }

  querySelectorAll() {
    return [];
  }

  getElementById() {
    return null;
  }
}

class Inert {
  observe() {}
  unobserve() {}
  disconnect() {}
}

export class FakeWindow extends EventTarget {
  readonly HTMLIFrameElement = Inert;
  readonly HTMLElement = FakeElement;
  readonly Element = FakeElement;
  readonly Node = FakeNode;
  readonly ResizeObserver = Inert;
  readonly MutationObserver = Inert;
  readonly innerWidth = 1200;
  closed = false;
  screenX = 0;
  screenY = 0;
  outerWidth = 0;
  outerHeight = 0;

  readonly opened: string[] = [];
  readonly popups: FakeWindow[] = [];

  constructor(readonly document: FakeDocument) {
    super();
    document.defaultView = this;
  }

  open(_url: string, _target: string, features: string) {
    const popup = new FakeWindow(new FakeDocument());
    this.opened.push(features);
    this.popups.push(popup);

    return popup;
  }

  /** As in a browser, closing a window hides its page. */
  close() {
    if (this.closed) return;
    this.closed = true;
    this.dispatchEvent(new Event("pagehide"));
  }

  focus() {}
}

export const main = new FakeWindow(new FakeDocument());

export const stored = new Map<string, string>();

const fakes = {
  window: main,
  document: main.document,
  location: { search: TEST_API_SEARCH },
  localStorage: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  },
  MutationObserver: Inert,
  ResizeObserver: Inert,
  IntersectionObserver: Inert,
  EventSource: class extends EventTarget {
    close() {}
  },
  HTMLElement: FakeElement,
  Element: FakeElement,
  Node: FakeNode,
  requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
};

/** Puts the fake window in place for the calling test file, and takes it away after. */
export function installFakeWindow() {
  let saved: ReadonlyArray<readonly [string, PropertyDescriptor | undefined]> = [];
  let languages: PropertyDescriptor | undefined;

  beforeAll(() => {
    saved = Object.keys(fakes).map(
      (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
    );
    languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.assign(globalThis, fakes);
    Object.defineProperty(navigator, "languages", { value: ["en"], configurable: true });
  });

  beforeEach(() => {
    main.opened.length = 0;
    main.popups.length = 0;
    main.document.focused = false;
    main.document.commands.length = 0;
    stored.clear();
  });

  afterAll(() => {
    for (const [key, descriptor] of saved)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);

    if (languages) Object.defineProperty(navigator, "languages", languages);
    else Reflect.deleteProperty(navigator, "languages");
  });
}

export const childWindow = () => new FakeWindow(new FakeDocument());

/** A root in the main window under an editor session that has `item` open. */
export async function board(item: ItemDetail) {
  const { EditorContext } = await import("../web/src/lib/editor-context.ts");
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const session = new EditorSession();
  session.rememberItem(item);
  const host = main.document.body.appendChild(main.document.createElement("div"));
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React only uses the node methods the fake DOM implements.
  const root: Root = createRoot(container as Element);

  return {
    session,
    render: (node: ReactNode) =>
      act(() => root.render(createElement(EditorContext, { value: session }, node))),
    unmount: async () => {
      try {
        await act(() => root.unmount());
      } finally {
        host.remove();
      }
    },
  };
}
