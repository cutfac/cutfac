import { join, resolve } from "node:path";

import { ConfigProvider, Effect, FileSystem, Schedule, Schema } from "effect";

import { fromTomlString } from "../src/core/configText.ts";
import { FakeAgentDir } from "./support.ts";

/**
 * `codex mcp add | remove | list | get` as Codex 0.179 does them: the config is
 * `$CODEX_HOME/config.toml`, where a CODEX_HOME that doesn't exist is an error, or
 * `$HOME/.codex/config.toml`, taking `..` in HOME lexically, whose folder every command makes when
 * missing, as Codex does when it starts; links are followed. A server's table is replaced in place
 * or dropped, and the rest of the file, comments too, is kept. `list` and `get` lay the project's
 * `.codex/config.toml` over the user's, as Codex does for a trusted project. For tests, files in
 * the Codex home: `fail-add` and `fail-remove` make those fail; `after-add.toml` or
 * `after-remove.toml` is written over the config once that command succeeds, and
 * `after-remove.mkdir` names a folder made then, as another process would;
 * `hold-add-<folder>`, there or beside the fake, holds an add for a workspace of that folder name
 * until it is gone, with `.waiting` beside it; `ignore-term` makes the command ignore SIGTERM.
 */
const FAKE_CODEX = `
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { normalize } from "node:path";

const [group, verb, name, ...rest] = process.argv.slice(2);
if (group !== "mcp") process.exit(1);
const home = process.env.CODEX_HOME ?? normalize(process.env.HOME + "/.codex");
if (process.env.CODEX_HOME === undefined) mkdirSync(home, { recursive: true });
if (existsSync(home + "/ignore-term")) process.on("SIGTERM", () => {});
const file = home + "/config.toml";
const read = () => (existsSync(file) ? readFileSync(file, "utf8") : "");
const DATES = /^[ \\t]*[\\w.-]+[ \\t]*=[ \\t]*\\d{4}-\\d{2}-\\d{2}.*$/gm;
const servers = (text) => Bun.TOML.parse(text.replace(DATES, "")).mcp_servers ?? {};
const projectFile = process.cwd() + "/.codex/config.toml";
const project = () => (existsSync(projectFile) ? servers(readFileSync(projectFile, "utf8")) : {});
const effective = () => ({ ...servers(read()), ...project() });

const shown = (server, entry) => ({
  name: server,
  enabled: entry.enabled !== false,
  transport: entry.url === undefined
    ? { type: "stdio", command: entry.command, args: entry.args ?? [] }
    : { type: "streamable_http", url: entry.url },
});

const put = (text, server, table) => {
  const lines = text.split("\\n");
  const start = lines.indexOf("[mcp_servers." + server + "]");
  const next = lines.findIndex((line, i) => i > start && line.startsWith("["));
  const end = next === -1 ? lines.length : next;
  if (start === -1) return table === undefined ? text : [...lines, ...table].join("\\n");
  return [...lines.slice(0, start), ...(table ?? []), ...lines.slice(end)].join("\\n");
};

const hook = (suffix, apply) => {
  const path = home + "/after-" + verb + suffix;
  if (!existsSync(path)) return;
  const contents = readFileSync(path, "utf8");
  rmSync(path);
  apply(contents);
};

const write = (text) => {
  mkdirSync(home, { recursive: true });
  writeFileSync(file, text);
  hook(".toml", (contents) => {
    const tables = contents.split(/^(?=\\[)/m).filter((table) => table.trim() !== "");
    writeFileSync(file, tables.reduce((all, table) => {
      const header = table.split("\\n")[0];
      return put(all, header.slice("[mcp_servers.".length, -1), [...table.trimEnd().split("\\n"), ""]);
    }, read()));
  });
  hook(".mkdir", (contents) => mkdirSync(contents.trim(), { recursive: true }));
};

if (verb === "list") {
  console.log(JSON.stringify(Object.entries(effective()).map(([server, entry]) => shown(server, entry))));
} else if (verb === "get") {
  const entry = effective()[name];
  if (entry === undefined) {
    console.error("No MCP server named '" + name + "' found.");
    process.exit(1);
  }
  console.log(JSON.stringify(shown(name, entry)));
} else if (verb === "add") {
  if (existsSync(home + "/fail-add")) {
    console.error("fake codex: could not add " + name);
    process.exit(1);
  }
  const [, command, ...args] = rest;
  const held = "/hold-add-" + args.at(-1).split("/").pop();
  const hold = [home, import.meta.dir].map((dir) => dir + held).find(existsSync) ?? home + held;
  if (existsSync(hold)) writeFileSync(hold + ".waiting", "");
  for (let waited = 0; waited < 1000 && existsSync(hold); waited++) Bun.sleepSync(10);
  write(put(read(), name, ["[mcp_servers." + name + "]", "command = " + JSON.stringify(command), "args = " + JSON.stringify(args), ""]));
} else if (verb === "remove") {
  if (existsSync(home + "/fail-remove")) {
    console.error("fake codex: could not remove " + name);
    process.exit(1);
  }
  if (servers(read())[name] === undefined) process.exit(1);
  write(put(read(), name, undefined));
} else {
  process.exit(1);
}
`;

/** A server's table in a Codex `config.toml`. */
export const codexTable = (name: string, command: string, args: ReadonlyArray<string>) =>
  `[mcp_servers.${name}]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`;

/** How Cutfac registers the server for `root`. */
export const cutfacTable = (name: string, root: string) =>
  codexTable(name, "/opt/cutfac", ["mcp", "--workspace", root]);

const decodeServers = Schema.decodeUnknownEffect(
  fromTomlString(
    Schema.Struct({
      mcp_servers: Schema.optionalKey(
        Schema.Record(
          Schema.String,
          Schema.Struct({
            command: Schema.optionalKey(Schema.String),
            args: Schema.optionalKey(Schema.Array(Schema.String)),
            url: Schema.optionalKey(Schema.String),
          }),
        ),
      ),
    }),
  ),
);

/**
 * A home of its own with no Codex folder yet, and a fake `codex` that keeps its servers in the
 * config Codex would use there. Every command it runs gets this HOME, unless its own points into
 * this sandbox, and a CODEX_HOME only when it does, so a test never reaches the real one. `script`
 * runs for every command but `codex mcp`.
 */
export const fakeCodexHome = (script = "exit 1\n") =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const fakes = yield* FakeAgentDir;
    const base = yield* fs.makeTempDirectoryScoped({ prefix: "cutfac-codex-" });
    const home = join(base, "home");
    const dir = join(home, ".codex");
    const config = join(dir, "config.toml");
    const fake = join(base, "fake-codex.js");

    const real = yield* fs.realPath(base);

    yield* fs.makeDirectory(home);
    yield* fs.writeFileString(fake, FAKE_CODEX);
    yield* fakes.bin(
      "codex",
      `case "\${HOME-}" in
  "${base}"/*|"${real}"/*) ;;
  *) export HOME="${home}" ;;
esac
case "\${CODEX_HOME-}" in
  "${base}"/*|"${real}"/*)
    CODEX_HOME=$(cd -P "$CODEX_HOME" 2>/dev/null && pwd -P) || {
      echo "Error: failed to resolve CODEX_HOME" >&2
      exit 1
    }
    export CODEX_HOME ;;
  *) unset CODEX_HOME ;;
esac
if [ "$1" = mcp ]; then exec "${process.execPath}" "${fake}" "$@"; fi
${script}`,
    );

    const text = fs.readFileString(config).pipe(Effect.orElseSucceed(() => ""));

    /** Write `name` in the default Codex folder, making it first. */
    const put = (name: string, contents: string) =>
      Effect.andThen(
        fs.makeDirectory(dir, { recursive: true }),
        fs.writeFileString(join(dir, name), contents),
      ).pipe(Effect.orDie);

    /**
     * Wait until `name` is in the default Codex folder, or at `name` when it is absolute, as a hook
     * the fake reached leaves it.
     */
    const until = (name: string) =>
      fs
        .exists(resolve(dir, name))
        .pipe(
          Effect.repeat({ until: (found) => found, schedule: Schedule.spaced("10 millis") }),
          Effect.timeout("10 seconds"),
          Effect.orDie,
        );

    return {
      base,
      home,
      dir,
      bin: join(fakes.dir, "bin", "codex"),
      text,
      put,
      until,
      remove: (name: string) => fs.remove(resolve(dir, name)).pipe(Effect.orDie),
      seed: (toml: string) => put("config.toml", toml),
      servers: text.pipe(
        Effect.flatMap(decodeServers),
        Effect.map((decoded) => decoded.mcp_servers ?? {}),
        Effect.orDie,
      ),
      /** `effect` with the fakes on PATH and this home, but `env`, as the environment. */
      provide: <A, E, R>(
        effect: Effect.Effect<A, E, R>,
        env: Readonly<Record<string, string>> = {},
      ) =>
        Effect.provideService(
          effect,
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv({ env: { PATH: join(fakes.dir, "bin"), HOME: home, ...env } }),
        ),
    };
  }).pipe(Effect.orDie);
