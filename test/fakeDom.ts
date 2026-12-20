/** Just the DOM operations React uses to build and update a view, for tests without a browser. */
export class FakeNode {
  readonly attributes = new Map<string, string>();
  readonly childNodes: FakeNode[] = [];
  readonly style: Record<string, string> = {};
  parentNode: FakeNode | null = null;
  textContent = "";

  constructor(
    readonly nodeName: string,
    readonly nodeType = 1,
    readonly namespaceURI = "http://www.w3.org/1999/xhtml",
  ) {}

  get ownerDocument() {
    return fakeDocument;
  }

  get tagName() {
    return this.nodeName.toUpperCase();
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  insertBefore(child: FakeNode, before: FakeNode | null) {
    child.parentNode?.removeChild(child);
    const index = before ? this.childNodes.indexOf(before) : -1;

    if (index < 0) this.childNodes.push(child);
    else this.childNodes.splice(index, 0, child);
    child.parentNode = this;

    return child;
  }

  appendChild(child: FakeNode) {
    return this.insertBefore(child, null);
  }

  removeChild(child: FakeNode) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;

    return child;
  }

  setAttribute(name: string, value: string | number | boolean) {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string) {
    return this.attributes.has(name);
  }

  addEventListener() {}

  removeEventListener() {}
}

export const fakeDocument = {
  documentElement: {},
  activeElement: null,
  createElement: (name: string) => new FakeNode(name),
  createElementNS: (namespace: string, name: string) => new FakeNode(name, 1, namespace),
  createTextNode: (text: string) => Object.assign(new FakeNode("#text", 3), { nodeValue: text }),
  addEventListener() {},
  removeEventListener() {},
};
