import { Option, Schema } from "effect";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.JsonObject));

const decodeKey = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

type Member = { key: number; start: number; end: number };

type ObjectSpan = { offset: number; members: Map<string, Member>; last?: Member };

// Keep offsets into the original text; Bun.JSONC accepts trailing garbage.
function maskComments(text: string) {
  return text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (token) =>
    token.startsWith("/") ? " ".repeat(token.length) : token,
  );
}

// Schema sees only the last value of a duplicate key. Index members before trusting any
// launch, including duplicates written using different Unicode escapes.
export function readJson(text: string, comments: boolean) {
  const masked = comments ? maskComments(text) : text;

  const json = comments
    ? masked.replace(/"(?:\\.|[^"\\])*"|[{[,]\s*,|,(?=\s*[}\]])/g, (token) =>
        token === "," ? " " : token,
      )
    : text;

  const decoded = decode(json);

  if (Option.isNone(decoded)) return Option.none();

  const objects = new Map<number, ObjectSpan>();
  const stack: ObjectSpan[] = [];
  let previous = "";
  let previousOffset = 0;
  let end = 0;
  let pending: Member | undefined;

  for (const { 0: token, index } of json.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]:,]|[^\s{}[\]:,"]+/g)) {
    if (pending !== undefined) {
      pending.start = index;
      pending = undefined;
    }

    const scope = stack.at(-1);

    if (token === "{" || token === "[") {
      const object: ObjectSpan = { offset: index, members: new Map() };
      stack.push(object);

      if (token === "{") objects.set(index, object);
    } else if (token === ":") {
      const key = decodeKey(previous);

      if (
        scope === undefined ||
        Option.isNone(key) ||
        key.value === "__proto__" ||
        scope.members.has(key.value)
      )
        return Option.none();
      pending = { key: previousOffset, start: 0, end: 0 };
      scope.members.set(key.value, pending);
      scope.last = pending;
    } else if (token === "," || token === "}" || token === "]") {
      if (scope?.last !== undefined) scope.last.end = end;

      if (token !== ",") stack.pop();
    }

    previous = token;
    previousOffset = index;
    end = index + token.length;
  }

  const root = objects.values().next().value;

  if (root === undefined) return Option.none();

  return Option.some({ root, objects, json, masked, document: decoded.value, text });
}

type JsonFile = Option.Option.Value<ReturnType<typeof readJson>>;

export function insertJson(file: JsonFile, parent: ObjectSpan, key: string, value: Schema.Json) {
  const at = parent.offset + 1;
  const comma = parent.members.size === 0 ? "" : ",";

  return `${file.text.slice(0, at)}${JSON.stringify(key)}:${JSON.stringify(value)}${comma}${file.text.slice(at)}`;
}

function commentsIn(file: JsonFile, from: number, to: number) {
  return file.text
    .slice(from, to)
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*(?:\r?\n|\r)?|\/\*[\s\S]*?\*\/|[^"/]+/g, (token) =>
      token.startsWith("/") ? token : "",
    );
}

export function jsonEditor(text: string, comments: boolean, path: readonly string[], name: string) {
  const decoded = readJson(text, comments);

  if (Option.isNone(decoded)) return Option.none();
  const file = decoded.value;
  let parent = file.root;

  for (const [i, key] of path.entries()) {
    const member = parent.members.get(key);

    if (member === undefined) {
      const container = parent;

      return Option.some({
        entry: Option.none<Schema.JsonObject>(),
        insert: (entry: Schema.JsonObject) =>
          insertJson(
            file,
            container,
            key,
            path
              .slice(i + 1)
              .reduceRight<Schema.JsonObject>((value, k) => ({ [k]: value }), { [name]: entry }),
          ),
        update: () => Option.none<string>(),
        remove: () => Option.none<string>(),
      });
    }

    const child = file.objects.get(member.start);

    if (child === undefined) return Option.none();
    parent = child;
  }

  const member = parent.members.get(name);

  const entry =
    member !== undefined ? decode(file.json.slice(member.start, member.end)) : Option.none();

  if (member !== undefined && Option.isNone(entry)) return Option.none();

  function remove() {
    if (member === undefined) return Option.none();
    const before = file.json.slice(parent.offset, member.key).trimEnd();
    const after = file.masked.slice(member.end).search(/\S/);
    const followingComma = file.masked[member.end + after] === ",";

    const start =
      !followingComma && before.endsWith(",") ? parent.offset + before.length - 1 : member.key;

    const end = followingComma ? member.end + after + 1 : member.end;

    return Option.some(text.slice(0, start) + commentsIn(file, start, end) + text.slice(end));
  }

  function update(fields: Schema.JsonObject) {
    const target = member === undefined ? undefined : file.objects.get(member.start);

    if (target === undefined) return Option.none();
    const edits = [];

    for (const [key, value] of Object.entries(fields)) {
      const field = target.members.get(key);

      if (field === undefined) return Option.none();
      edits.push({
        ...field,
        replacement: commentsIn(file, field.start, field.end) + JSON.stringify(value),
      });
    }

    return Option.some(
      edits
        .toSorted((a, b) => b.start - a.start)
        .reduce((s, e) => s.slice(0, e.start) + e.replacement + s.slice(e.end), text),
    );
  }

  return Option.some({
    entry,
    insert: (value: Schema.JsonObject) => insertJson(file, parent, name, value),
    update,
    remove,
  });
}
