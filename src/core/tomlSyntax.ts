import { Option, Schema } from "effect";

type Statement =
  | { kind: "field"; path: string[]; valueStart: number }
  | { kind: "table" | "array"; path: string[] };

type Line = Statement & { start: number; end: number; comments: string[] };

type Scope = Map<
  string,
  "field" | { kind: "implicit" | "dotted" | "table" | "array"; children: Scope }
>;

// Bun accepts repeated table headers and extending sealed inline tables.
function declare(base: Scope, path: string[], kind: Statement["kind"]) {
  let scope = base;

  for (const part of path.slice(0, -1)) {
    const child = scope.get(part);

    if (child === "field") return Option.none();

    if (kind === "field" && (child?.kind === "table" || child?.kind === "array"))
      return Option.none();
    const children: Scope = child?.children ?? new Map();

    if (child === undefined || kind === "field")
      scope.set(part, { kind: kind === "field" ? "dotted" : "implicit", children });
    scope = children;
  }

  const key = path.at(-1);

  if (key === undefined) return Option.none();
  const previous = scope.get(key);

  if (kind === "field") {
    if (previous !== undefined) return Option.none();
    scope.set(key, "field");

    return Option.some(base);
  }

  if (previous === "field") return Option.none();

  if (previous !== undefined && previous.kind !== (kind === "array" ? "array" : "implicit"))
    return Option.none();

  const children: Scope =
    kind === "table" && previous !== undefined ? previous.children : new Map();

  scope.set(key, { kind, children });

  return Option.some(children);
}

const escapes = new Map([
  ["b", "\b"],
  ["t", "\t"],
  ["n", "\n"],
  ["f", "\f"],
  ["r", "\r"],
  ['"', '"'],
  ["\\", "\\"],
]);

const time = /(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?/y;

const offset = /(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)/y;

const decimal = /[+-]?(?:inf|nan|(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?)/y;

const integer = /0(?:x[\da-fA-F](?:_?[\da-fA-F])*|o[0-7](?:_?[0-7])*|b[01](?:_?[01])*)/y;

// Bun 1.3 rejects escaped NUL and swaps \t and \f. Escape controls and the
// escape prefix itself so distinct keys stay distinct in the decode copy.
function quoteString(value: string) {
  return JSON.stringify(
    value.replace(
      /[\p{Cc}\uE000]/gu,
      (char) => `\uE000${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    ),
  );
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.JsonObject));

export function restoreTomlStrings(entry: Schema.JsonObject) {
  const json = JSON.stringify(entry);

  return json.includes("\uE000")
    ? decodeJson(json.replace(/\uE000([\da-f]{4})/g, "\\u$1"))
    : Option.some(entry);
}

function calendarDay(date: RegExpExecArray) {
  const year = Number(date[1]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const day = Number(date[3]);

  return day >= 1 && day <= (days[Number(date[2])] ?? 0);
}

export function tomlSyntax(text: string) {
  if (/[^\t\r\n\u0020-\u007e\u0080-\u{10ffff}]|\r(?!\n)|\p{Cs}/u.test(text)) return Option.none();
  const lines: Line[] = [];
  const root: Scope = new Map();
  let scope = root;
  let at = 0;
  let comments: string[] = [];
  let copy = "";
  let copied = 0;

  function replace(start: number, value: string) {
    copy += text.slice(copied, start) + value;
    copied = at;
  }

  function take(token: string) {
    if (!text.startsWith(token, at)) return false;
    at += token.length;

    return true;
  }

  function read(pattern: RegExp) {
    pattern.lastIndex = at;
    const match = pattern.exec(text);

    if (match !== null) at = pattern.lastIndex;

    return match;
  }

  const newline = () => take("\n") || take("\r\n");
  const space = () => read(/[ \t]+/y);

  function comment() {
    const match = read(/#[^\r\n]*/y);

    if (match !== null) comments.push(match[0]);
  }

  function escape(multi: boolean) {
    if (multi && read(/[ \t]*\r?\n[ \t\r\n]*/y) !== null) return Option.some("");
    const unicode = read(/(?:u[\da-fA-F]{4}|U[\da-fA-F]{8})/y);

    if (unicode === null) return Option.fromNullishOr(escapes.get(text.charAt(at++)));
    const code = Number.parseInt(unicode[0].slice(1), 16);

    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return Option.none();

    return Option.some(String.fromCodePoint(code));
  }

  function quoted(allowMultiline: boolean) {
    const start = at;
    const quote = text[at];

    if (quote !== '"' && quote !== "'") return Option.none();
    at++;
    const multi = allowMultiline && take(quote + quote);

    if (multi) newline();
    let value = "";

    while (at < text.length) {
      const plain = read(quote === '"' ? /[^"\\\r\n]+/y : /[^'\r\n]+/y);

      if (plain !== null) value += plain[0];
      else if (take(quote)) {
        if (multi && !take(quote + quote)) {
          value += quote;
          continue;
        }

        if (multi && take(quote)) {
          value += quote;

          if (take(quote)) value += quote;
        }

        // Bun misreads \U escapes, continuation whitespace and extra closing quotes.
        replace(start, quoteString(value));

        return Option.some(value);
      } else if (multi && newline()) value += "\n";
      else if (quote === '"' && take("\\")) {
        const escaped = escape(multi);

        if (Option.isNone(escaped)) return Option.none();
        value += escaped.value;
      } else return Option.none();
    }

    return Option.none();
  }

  function keys() {
    const path: string[] = [];

    do {
      space();
      const start = at;
      const bare = read(/[A-Za-z0-9_-]+/y);

      if (bare !== null) {
        path.push(bare[0]);

        // Otherwise Bun can treat a numeric dotted key as a single number.
        if (/^[-\d]/.test(bare[0])) replace(start, JSON.stringify(bare[0]));
      } else {
        const part = quoted(false);

        if (Option.isNone(part)) return Option.none();
        path.push(part.value);
      }

      space();
    } while (take("."));

    return Option.some(path);
  }

  function scalar() {
    const start = at;
    const date = read(/(\d{4})-(\d\d)-(\d\d)/y);

    if (date !== null) {
      if (!calendarDay(date)) return false;

      if (read(/[Tt ](?=\d\d:)/y) !== null) {
        if (read(time) === null) return false;
        read(offset);
      }
    } else if (read(time) === null) {
      return take("true") || take("false") || read(integer) !== null || read(decimal) !== null;
    }

    // Only native date/time values need quoting in the decode copy.
    replace(start, JSON.stringify(text.slice(start, at)));

    return true;
  }

  function arraySpace() {
    do {
      space();
      comment();
    } while (newline());
  }

  function array(): boolean {
    // Bun tokenizes adjacent brackets as array-of-tables delimiters.
    if (text[at] === "[") replace(at, " ");
    arraySpace();

    while (text[at] !== "]") {
      if (!readValue()) return false;
      arraySpace();

      if (!take(",")) break;
      arraySpace();
    }

    if (!take("]")) return false;

    if (text[at] === "]") replace(at, " ");

    return true;
  }

  function inlineTable(): boolean {
    const start = at;
    const fields: Scope = new Map();
    space();

    if (take("}")) return true;

    do {
      if (Option.isNone(assignment(fields))) return false;
      space();
    } while (take(","));

    return take("}") && !text.slice(start, at).includes("\n");
  }

  function readValue(): boolean {
    if (take("[")) return array();

    if (take("{")) return inlineTable();

    if (text[at] === '"' || text[at] === "'") return Option.isSome(quoted(true));

    return scalar();
  }

  function assignment(fields: Scope): Option.Option<Statement> {
    const path = keys();

    if (Option.isNone(path) || !take("=") || Option.isNone(declare(fields, path.value, "field")))
      return Option.none();
    space();
    const valueStart = at;

    return readValue()
      ? Option.some({ kind: "field", path: path.value, valueStart })
      : Option.none();
  }

  function header(): Option.Option<Statement> {
    const kind = take("[") ? "array" : "table";
    const path = keys();

    if (Option.isNone(path) || !take(kind === "array" ? "]]" : "]")) return Option.none();
    const table = declare(root, path.value, kind);

    if (Option.isNone(table)) return Option.none();
    scope = table.value;

    return Option.some({ kind, path: path.value });
  }

  while (at < text.length) {
    const start = at;
    comments = [];
    space();
    comment();

    if (newline() || at === text.length) continue;
    const statement = take("[") ? header() : assignment(scope);

    if (Option.isNone(statement)) return Option.none();
    space();
    comment();

    if (at < text.length && !newline()) return Option.none();
    lines.push({ ...statement.value, start, end: at, comments });
  }

  return Option.some({ lines, copy: copy + text.slice(copied) });
}
