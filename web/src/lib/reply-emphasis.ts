const LETTER = /^\p{L}$/u;

const LINE_PREFIX = /^[ \t>*+0-9.)-]+/;

const UNSAFE = /[`\\@[\]]|:\/\/|www\./i;

const STRONG = /(?<!\*)\*\*([^\s*](?:[^*]*[^\s*])?)\*\*(?!\*)/g;

/** From the first to the last character that CommonMark doesn't classify as punctuation. */
const BODY = /[^\p{P}\p{S}](?:.*[^\p{P}\p{S}])?/su;

const MOVABLE = /^['"‘’“”«»‹›「」『』〈〉《》()（）【】〔〕［］.,!?:;…·。、！？：；，．]*$/u;

const ENTITY = /&(?:[a-z][a-z0-9]*|#\d+|#x[\da-f]+)$/i;

function codePointAt(text: string, index: number): string {
  const code = text.codePointAt(index);

  return code === undefined ? "" : String.fromCodePoint(code);
}

function codePointBefore(text: string, index: number): string {
  const low = index > 0 ? text.charCodeAt(index - 1) : 0;
  const high = index > 1 ? text.charCodeAt(index - 2) : 0;
  const paired = low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff;

  return index <= 0 ? "" : paired ? text.slice(index - 2, index) : text.charAt(index - 1);
}

function rewriteLine(line: string): string {
  return line.replace(STRONG, (match: string, inner: string, offset: number) => {
    if (inner.includes("|")) return match;

    const body = BODY.exec(inner);

    if (!body || body[0].trim() !== body[0]) return match;

    const before = inner.slice(0, body.index);
    const after = inner.slice(body.index + body[0].length);
    const next = codePointAt(line, offset + match.length);
    const opening = before !== "" && LETTER.test(codePointBefore(line, offset));
    const closing = after !== "" && LETTER.test(next);

    if (!opening && !closing) return match;

    if (!MOVABLE.test(before) || !MOVABLE.test(after)) return match;

    if (/[.:]$/.test(after) && /\d/.test(next)) return match;

    // The longest HTML entity name is 31 characters; never rescan the whole line.
    if (before.startsWith(";") && ENTITY.test(line.slice(Math.max(0, offset - 40), offset)))
      return match;

    if (after.startsWith(";") && ENTITY.test(body[0])) return match;

    return `${before}**${body[0]}**${after}`;
  });
}

function indentedPrefix(line: string): boolean {
  const prefix = LINE_PREFIX.exec(line)?.[0] ?? "";

  return prefix.includes("\t") || prefix.includes("    ");
}

function rewriteParagraph(lines: ReadonlyArray<string>): string {
  const text = lines.join("\n");

  if (UNSAFE.test(text)) return text;

  return lines.map(rewriteLine).join("\n");
}

/**
 * Fixes bold punctuation beside a particle only in replies that are plainly prose. Anything that
 * could hold code, a URL or HTML is left byte-for-byte; don't relax the gate to fix a false negative.
 */
export function replyText(markdown: string): string {
  if (markdown.includes("```") || markdown.includes("~~~") || markdown.includes("<"))
    return markdown;

  const lines = markdown.split("\n");

  if (lines.some(indentedPrefix)) return markdown;

  const out: string[] = [];
  let paragraph: string[] = [];

  const flush = () => {
    if (paragraph.length === 0) return;
    out.push(rewriteParagraph(paragraph));
    paragraph = [];
  };

  for (const line of lines) {
    if (/^[ \t\r]*$/.test(line)) {
      flush();
      out.push(line);
      continue;
    }

    paragraph.push(line);
  }

  flush();

  return out.join("\n");
}
