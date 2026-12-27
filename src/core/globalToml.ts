import { Option, Schema } from "effect";

import { fromTomlString } from "./configText.ts";
import { restoreTomlStrings, tomlSyntax } from "./tomlSyntax.ts";

const tables = Schema.Record(Schema.String, Schema.Unknown);

const decode = Schema.decodeUnknownOption(fromTomlString(tables));

const servers = Schema.decodeUnknownOption(tables);

const jsonObject = Schema.decodeUnknownOption(Schema.JsonObject);

function scan(text: string) {
  const syntax = tomlSyntax(text);

  if (Option.isNone(syntax)) return Option.none();
  const { lines, copy } = syntax.value;
  const document = decode(copy);

  if (Option.isNone(document)) return Option.none();
  const map = document.value["mcp_servers"];
  const entries = servers(map === undefined ? {} : map);

  if (Option.isNone(entries)) return Option.none();

  return Option.some({ lines, document: document.value, entries: entries.value });
}

function withoutTarget(document: typeof tables.Type, entries: typeof tables.Type, name: string) {
  return {
    ...document,
    mcp_servers: Object.fromEntries(Object.entries(entries).filter(([key]) => key !== name)),
  };
}

export function tomlEditor(text: string, name: string) {
  const parsed = scan(text);

  if (Option.isNone(parsed)) return Option.none();
  const { lines, document, entries } = parsed.value;
  const entry = Option.flatMap(jsonObject(entries[name]), restoreTomlStrings);

  if (Object.hasOwn(entries, name) && Option.isNone(entry)) return Option.none();
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const owned: typeof lines = [];
  let found = false;
  let inside = false;
  let root = true;

  for (const line of lines) {
    const [key, server, child] = line.path;

    if (line.kind === "field") {
      if (root && key === "mcp_servers" && line.path.length === 1) return Option.none();

      if (inside && line.path.length !== 1) return Option.none();
    } else {
      root = false;
      inside =
        line.kind === "table" &&
        key === "mcp_servers" &&
        server === name &&
        (line.path.length === 2 || (line.path.length === 3 && child === "env"));

      if (inside && child === undefined) found = true;
    }

    if (inside) owned.push(line);
  }

  if (Option.isSome(entry) !== found) return Option.none();

  function insert(value: Schema.JsonObject) {
    const prefix = text === "" || text.endsWith("\n") ? "" : newline;

    return (
      text +
      prefix +
      [
        `[mcp_servers.${name}]`,
        `command = ${JSON.stringify(value["command"])}`,
        `args = ${JSON.stringify(value["args"])}`,
        `env = { CUTFAC_MANAGED = "${name}" }`,
        "",
      ].join(newline)
    );
  }

  function splice(fields: Schema.JsonObject | null) {
    let next = "";
    let offset = 0;

    for (const line of owned) {
      const value = line.kind === "field" ? fields?.[line.path[0] ?? ""] : undefined;

      if (fields !== null && value === undefined) continue;
      next += text.slice(offset, line.start);

      if (line.kind === "field" && value !== undefined) {
        next += text.slice(line.start, line.valueStart) + JSON.stringify(value);

        if (line.comments.length > 0) next += " ";
      }

      next += line.comments.join(newline);

      if ((line.comments.length > 0 || value !== undefined) && text[line.end - 1] === "\n")
        next += newline;
      offset = line.end;
    }

    next += text.slice(offset);
    const check = scan(next);

    if (
      Option.isNone(check) ||
      !Bun.deepEquals(
        withoutTarget(document, entries, name),
        withoutTarget(check.value.document, check.value.entries, name),
      )
    )
      return Option.none();

    return Option.some(next);
  }

  return Option.some({
    entry,
    insert,
    update: (fields: Schema.JsonObject) => splice(fields),
    remove: () => splice(null),
  });
}
