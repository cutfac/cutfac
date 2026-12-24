import { Option, Schema } from "effect";

import { shownText } from "./agentParse.ts";

export const decodeArgument = Schema.decodeUnknownOption(
  Schema.Union([Schema.String, Schema.Array(Schema.String)]),
);

export const isNonBlankParts = (parts: ReadonlyArray<string>) =>
  parts.length > 0 && parts[0]?.trim() !== "" && parts.some((part) => part.trim() !== "");

export function commandOf(input: Schema.JsonObject) {
  const values = (key: string) => Option.toArray(decodeArgument(input[key])).flat();
  const command = values("command");

  return isNonBlankParts(command)
    ? Option.some([...command, ...values("args")].join(" "))
    : Option.none<string>();
}

export function toolLines(lines: readonly string[]) {
  return [...new Set(lines)].filter((line) => line.trim() !== "").join("\n");
}

const SAFE_ADDRESS_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:", "ftp:"]);

const HOST_PATTERN = /^(?:localhost|(?:[A-Za-z0-9-]+\.)+[A-Za-z0-9-]+)(?::(\d{1,5}))?$/;

const hasOmittedUrlParts = (url: URL) =>
  url.username !== "" ||
  url.password !== "" ||
  (url.pathname !== "" && url.pathname !== "/") ||
  url.search !== "" ||
  url.hash !== "";

interface ParsedAddress {
  readonly address: string;
  readonly omitted: boolean;
}

const hasControlChar = (text: string) =>
  Array.from(text).some((ch) => {
    const code = ch.charCodeAt(0);

    return code < 32 || code === 127;
  });

function parseSafeAddress(raw: string): Option.Option<ParsedAddress> {
  if (hasControlChar(raw)) return Option.none();

  const trimmed = raw.trim();

  if (trimmed === "") return Option.none();

  const hostMatch = HOST_PATTERN.exec(trimmed);

  if (hostMatch !== null) {
    const port = hostMatch[1];

    return port === undefined || Number(port) <= 65535
      ? Option.some({ address: trimmed, omitted: false })
      : Option.none();
  }

  const relative = trimmed.startsWith("//");

  if (relative && trimmed.startsWith("///")) return Option.none();

  const url = URL.parse(relative ? `https:${trimmed}` : trimmed);

  if (url === null || url.host === "" || (!relative && !SAFE_ADDRESS_PROTOCOLS.has(url.protocol)))
    return Option.none();

  const origin = relative ? `//${url.host}` : `${url.protocol}//${url.host}`;
  const omitted = hasOmittedUrlParts(url);

  return Option.some({ address: omitted ? `${origin}/…` : origin, omitted });
}

export function safeAddress(raw: string): Option.Option<string> {
  return Option.map(parseSafeAddress(raw), (parsed) => parsed.address);
}

const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]+:/i;

const INLINE_PROTOCOL_PATTERN = /https?:\/\/|wss?:\/\/|ftp:\/\/|file:\/\//i;

export type DispatcherLocation =
  | { readonly kind: "empty" }
  | { readonly kind: "address"; readonly value: string }
  | { readonly kind: "path"; readonly value: string }
  | { readonly kind: "unsafe" };

export function safeDispatcherLocation(path: string, root: string | undefined): DispatcherLocation {
  if (hasControlChar(path)) return { kind: "unsafe" };

  const trimmed = path.trim();

  if (trimmed === "") return { kind: "empty" };

  if (trimmed.startsWith("\\\\")) return { kind: "unsafe" };

  if (trimmed.startsWith("//") || URI_SCHEME_PATTERN.test(trimmed)) {
    const address = safeAddress(trimmed);

    return Option.isSome(address) ? { kind: "address", value: address.value } : { kind: "unsafe" };
  }

  if (INLINE_PROTOCOL_PATTERN.test(trimmed)) return { kind: "unsafe" };

  return { kind: "path", value: shownText(path, root) };
}

function splitShellWords(text: string) {
  const words: string[] = [];
  let current = "";
  let inWord = false;
  let quote: "'" | '"' | undefined;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";

    if (quote === "'") {
      if (ch === "'") quote = undefined;
      else current += ch;
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = undefined;
      } else if (ch === "\\" && i + 1 < text.length) {
        i++;
        current += text[i] ?? "";
      } else {
        current += ch;
      }

      continue;
    }

    if (/\s/.test(ch)) {
      if (inWord) {
        words.push(current);
        current = "";
        inWord = false;
      }

      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
      continue;
    }

    if (ch === "\\") {
      if (i + 1 >= text.length) {
        if (inWord) words.push(current);

        return { words, unclosed: true };
      }

      i++;
      current += text[i] ?? "";
      inWord = true;
      continue;
    }

    current += ch;
    inWord = true;
  }

  if (inWord) words.push(current);

  return { words, unclosed: quote !== undefined };
}

const SHORT_SECRET_FLAG = /^(?:-[HubKE]|-[Hu].+)$/;

const LONG_SECRET_FLAG_NAME =
  /(?:^|-)(?:header|proxy-header|user|proxy-user|token|secret|pass|password|passwd|pwd|key|api-?key|auth|authorization|cred|credential|cookie|bearer|oauth|netrc|cert|cacert|login|session|private)/i;

const AUTH_SCHEME_PATTERN = /\b(?:bearer|basic|digest)\s+\S/i;

const SECRET_ASSIGNMENT_PATTERN =
  /(?:^|[^a-z0-9_])(?:[a-z0-9_]*(?:token|secret|pass|passwd|pwd|key|auth|cred|cookie|session|jwt|sig|api))[a-z0-9_]*=/i;

const SECRET_HEADER_PATTERN =
  /^[a-z0-9_-]*(?:authorization|api-?key|token|secret|cookie|auth|pass|cred)[a-z0-9_-]*\s*:/i;

const INLINE_URL_PATTERN = /\b(?:https?|wss?|ftp|file):\/\/[^\s"'`<>]+/gi;

function isSecretToken(token: string): boolean {
  if (SHORT_SECRET_FLAG.test(token)) return true;

  if (token.startsWith("--")) {
    const eq = token.indexOf("=");
    const flagName = eq === -1 ? token.slice(2) : token.slice(2, eq);

    if (LONG_SECRET_FLAG_NAME.test(flagName)) return true;
  }

  return (
    AUTH_SCHEME_PATTERN.test(token) ||
    SECRET_ASSIGNMENT_PATTERN.test(token) ||
    SECRET_HEADER_PATTERN.test(token)
  );
}

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

const INTERPRETER_WRAPPERS = new Set([
  "env",
  "sudo",
  "timeout",
  "xargs",
  "nohup",
  "nice",
  "command",
  "builtin",
]);

const WRAPPER_VALUE_FLAGS = new Map<string, ReadonlySet<string>>([
  ["env", new Set(["-u", "-C", "--unset", "--chdir"])],
  ["sudo", new Set(["-u", "-g", "-C", "-h", "-p", "-r", "-t", "-T", "-U", "--user", "--group"])],
  ["timeout", new Set(["-k", "-s", "--kill-after", "--signal"])],
  ["xargs", new Set(["-I", "-L", "-n", "-P", "-d", "-E", "-s", "--max-args", "--max-procs"])],
  ["nice", new Set(["-n", "--adjustment"])],
]);

const OPAQUE_INTERPRETERS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "fish",
  "ksh",
  "csh",
  "tcsh",
  "ash",
  "pwsh",
  "powershell",
  "cmd",
  "cmd.exe",
  "node",
  "bun",
  "deno",
  "python",
  "python3",
  "ruby",
  "perl",
  "php",
  "osascript",
  "eval",
  "exec",
]);

function executableBasename(token: string): string {
  const slash = Math.max(token.lastIndexOf("/"), token.lastIndexOf("\\"));

  return (slash === -1 ? token : token.slice(slash + 1)).toLowerCase();
}

function isEnvSplitStringFlag(arg: string, hasNext: boolean): boolean {
  if (arg === "--split-string") return hasNext;

  if (arg.startsWith("--split-string=")) return true;

  if (!arg.startsWith("-") || arg.startsWith("--")) return false;

  for (let index = 1; index < arg.length; index++) {
    const ch = arg[index];

    if (ch === "u" || ch === "C") return false;

    if (ch === "S") return index + 1 < arg.length || hasNext;
  }

  return false;
}

function isOpaqueInterpreterInvocation(tokens: ReadonlyArray<string>): boolean {
  let i = 0;

  while (i < tokens.length) {
    const token = tokens[i];

    if (token === undefined) return false;

    if (ENV_ASSIGNMENT.test(token)) {
      i++;
      continue;
    }

    const base = executableBasename(token);

    if (INTERPRETER_WRAPPERS.has(base)) {
      i++;
      const valueFlags = WRAPPER_VALUE_FLAGS.get(base);

      while (i < tokens.length) {
        const arg = tokens[i];

        if (arg === undefined) return false;

        if (arg === "--") {
          i++;
          break;
        }

        if (arg.startsWith("-") && arg.length > 1) {
          if (base === "env" && isEnvSplitStringFlag(arg, i + 1 < tokens.length)) return true;

          i += valueFlags?.has(arg) === true ? 2 : 1;
          continue;
        }

        if ((base === "env" || base === "sudo") && ENV_ASSIGNMENT.test(arg)) {
          i++;
          continue;
        }

        break;
      }

      if (base === "timeout" && i < tokens.length) i++;
      continue;
    }

    return OPAQUE_INTERPRETERS.has(base) && i + 1 < tokens.length;
  }

  return false;
}

const hasUrlLikeText = (text: string) =>
  INLINE_PROTOCOL_PATTERN.test(text) ||
  /(?:^|[\s"'`])\/\/[^/\s]/.test(text) ||
  /\bdata:/i.test(text);

export interface DispatcherCommandInspection {
  readonly command: Option.Option<string>;
  readonly addresses: ReadonlyArray<string>;
  readonly hasAddress: boolean;
  readonly hidden: boolean;
}

export function inspectDispatcherCommand(
  commandParts: ReadonlyArray<string>,
  argParts: ReadonlyArray<string>,
): DispatcherCommandInspection {
  const split =
    commandParts.length === 1 && (argParts.length === 0 || /\s/.test(commandParts[0] ?? ""))
      ? splitShellWords(commandParts[0] ?? "")
      : undefined;

  const rawParts = [...commandParts, ...argParts];
  const hasRawControlUrl = rawParts.some((part) => hasControlChar(part) && hasUrlLikeText(part));

  const skipSplitCommandUrls =
    split !== undefined &&
    hasControlChar(commandParts[0] ?? "") &&
    hasUrlLikeText(commandParts[0] ?? "");

  let hide = (split?.unclosed ?? false) || hasRawControlUrl;
  const tokens = [...(split?.words ?? commandParts), ...argParts];
  const addresses: string[] = [];
  let hasAddress = hasRawControlUrl;

  if (isOpaqueInterpreterInvocation(tokens)) hide = true;

  const inspectUrl = (rawUrl: string) => {
    const parsed = parseSafeAddress(rawUrl);

    if (Option.isNone(parsed)) {
      hide = true;

      return;
    }

    hasAddress = true;

    if (!addresses.includes(parsed.value.address)) addresses.push(parsed.value.address);

    if (
      parsed.value.omitted ||
      rawUrl.includes("?") ||
      rawUrl.includes("#") ||
      rawUrl.includes("@")
    )
      hide = true;
  };

  for (const token of skipSplitCommandUrls ? argParts : tokens) {
    if (isSecretToken(token)) hide = true;

    if (hasControlChar(token) && hasUrlLikeText(token)) {
      hide = true;
      hasAddress = true;
      continue;
    }

    if (token.startsWith("//")) {
      inspectUrl(token);
      continue;
    }

    if (/^data:/i.test(token)) {
      hide = true;
      continue;
    }

    for (const match of token.matchAll(INLINE_URL_PATTERN)) inspectUrl(match[0]);
  }

  return {
    command: hide ? Option.none() : Option.some([...commandParts, ...argParts].join(" ")),
    addresses,
    hasAddress,
    hidden: hide,
  };
}
