const PUNCTUATION = /^[\p{P}\p{S}]$/u;

const WORD = /^[\p{L}\p{N}]$/u;

const LINE_PREFIX = /^[ \t>*+0-9.)-]+/;

const UNSAFE = /[`\\@[\]]|:\/\/|www\./i;

const STRONG = /(?<!\*)\*\*([^\s*](?:[^*]*[^\s*])?)\*\*(?!\*)/g;

/** CommonMark classifies this as neither whitespace nor punctuation, so it lets a delimiter flank. */
const WORD_JOINER = "\u2060";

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
    const opening =
      PUNCTUATION.test(codePointAt(line, offset + 2)) && WORD.test(codePointBefore(line, offset));

    const closing =
      PUNCTUATION.test(codePointBefore(line, offset + match.length - 2)) &&
      WORD.test(codePointAt(line, offset + match.length));

    if (!opening && !closing) return match;

    return `${opening ? `**${WORD_JOINER}` : "**"}${inner}${closing ? `${WORD_JOINER}**` : "**"}`;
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
