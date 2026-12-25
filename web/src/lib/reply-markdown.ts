import { timeSpans, timeHref } from "./reply-times.ts";

interface MdNode {
  type: string;
  value?: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  url?: string;
  children?: MdNode[];
}

function linked(node: MdNode): MdNode[] {
  const text = node.value ?? "";
  const spans = timeSpans(text);

  if (spans.length === 0) return [node];

  const out: MdNode[] = [];
  let at = 0;

  for (const span of spans) {
    if (span.index > at) out.push({ type: "text", value: text.slice(at, span.index) });

    out.push({
      type: "link",
      url: timeHref(span),
      children: [{ type: "text", value: span.text }],
    });
    at = span.index + span.text.length;
  }

  if (at < text.length) out.push({ type: "text", value: text.slice(at) });

  return out;
}

const emphasis = /(?<!\*)\*\*(?=\S)([^*\n]+\p{P})\*\*(?=[가-힣])/gu;

function quoted(node: MdNode): MdNode[] {
  const text = node.value ?? "";
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;

  if (
    !text.includes("**") ||
    (start !== undefined && end !== undefined && end - start !== text.length)
  )
    return [node];

  const out: MdNode[] = [];
  let at = 0;

  for (const match of text.matchAll(emphasis)) {
    if (match.index > at) out.push({ type: "text", value: text.slice(at, match.index) });
    out.push({ type: "strong", children: [{ type: "text", value: match[1]! }] });
    at = match.index + match[0].length;
  }

  if (at === 0) return [node];

  if (at < text.length) out.push({ type: "text", value: text.slice(at) });

  return out;
}

function walk(node: MdNode, split: (child: MdNode) => MdNode[]) {
  if (!node.children || node.type === "link") return;

  for (const child of node.children) walk(child, split);
  node.children = node.children.flatMap((child) => (child.type === "text" ? split(child) : child));
}

export const remarkReplies =
  ({ timestamps = false } = {}) =>
  (tree: MdNode) => {
    walk(tree, quoted);

    if (timestamps) walk(tree, linked);
  };
