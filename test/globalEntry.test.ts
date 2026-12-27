import { expect } from "bun:test";

import { Effect } from "effect";

import { editGlobalEntry } from "../src/core/globalEntry.ts";
import type { AgentName } from "../src/core/schema.ts";
import { it } from "./effect.ts";

function request(agent: AgentName, text: string) {
  return {
    agent,
    text,
    name: "cutfac" as const,
    launch: { command: "/new/cutfac", args: ["mcp", "--agent", agent] },
  };
}

const cases = [
  {
    agent: "claude",
    text: '{"projects":{"/a":{"mcpServers":{"cutfac":{"command":"other"}}}},"mcpServers":{  "notes": {} }}\n',
  },
  {
    agent: "opencode",
    text: '{\r\n// keep\r\n"mcp":{"timeout":300,"servers":{ /* notes */ "notes": {}, }},\r\n}\r\n',
  },
  {
    agent: "antigravity",
    text: '{"mcpServers":{ // a comment\n "notes":{"command":"//x/*y*/"},\n},}',
  },
  {
    agent: "codex",
    text: `created = 2024-02-29T12:34:56Z
prompt = """
[mcp_servers.cutfac]
command = "not a real table"
"""
[mcp_servers.notes]
command = "notes" # user
`,
  },
] as const;

it.effect.each(cases)(
  "$agent refresh moves only the marked executable and off preserves the other build",
  ({ agent, text }) =>
    Effect.gen(function* () {
      const prod = request(agent, text);

      const dev = {
        ...prod,
        name: "cutfac-dev" as const,
        launch: { command: "/bun", args: ["/repo/src/cli.ts", ...prod.launch.args] },
      };

      const both = yield* editGlobalEntry({ ...dev, action: "on" });
      const repeated = yield* editGlobalEntry({ ...dev, text: both.text, action: "on" });
      expect(repeated).toEqual({ text: both.text, connected: true });

      const stale = yield* editGlobalEntry({
        ...prod,
        text: both.text,
        launch: { ...prod.launch, command: "/old/cutfac" },
        action: "on",
      });

      const status = yield* editGlobalEntry({ ...prod, text: stale.text, action: "status" });
      expect(status).toEqual({ text: stale.text, connected: false });
      const refreshed = yield* editGlobalEntry({ ...prod, text: stale.text, action: "auto" });
      expect(refreshed.text).toBe(stale.text.replace("/old/cutfac", "/new/cutfac"));
      const off = yield* editGlobalEntry({ ...prod, text: refreshed.text, action: "off" });
      expect(off.text).toBe(both.text);
      expect((yield* editGlobalEntry({ ...dev, text: off.text, action: "off" })).text).toBe(text);
    }),
);

it.effect.each(cases)(
  "$agent refuses to replace or delete marked launches with run overrides",
  ({ agent, text }) =>
    Effect.gen(function* () {
      const input = request(agent, text);
      const added = yield* editGlobalEntry({ ...input, action: "on" });
      const unsafe = added.text.replace('"--agent"', '"--run","private","--agent"');

      for (const action of ["off", "auto", "on"] as const) {
        const error = yield* Effect.flip(editGlobalEntry({ ...input, text: unsafe, action }));
        expect(error.message).not.toContain("private");
      }
    }),
);

it.effect("Codex removes only real owned lines, keeping dates, comments and adjacent tables", () =>
  Effect.gen(function* () {
    const tail = `[profiles.work]
created = 2025-01-01
notes = '''
[mcp_servers.cutfac]
args = ["bogus"]
'''
`;

    const text = `[mcp_servers.cutfac] # title
command = "/old/cutfac"
args = [
  "mcp", # remember
  "--agent", "codex",
]
# settings
[mcp_servers.cutfac.env]
CUTFAC_MANAGED = "cutfac"
${tail}`;

    const result = yield* editGlobalEntry({ ...request("codex", text), action: "off" });
    expect(result.text).toBe(`# title\n# remember\n# settings\n${tail}`);
  }),
);

const malformedToml = [
  "when = 12:34:56Z",
  "when = 12:34:56+01:00",
  "when = 2024-02-30",
  "when = 2024-02-29T12:34:56-24:00",
  'other = ["a" "b"]',
  "other = [foo]",
  "other = bar",
  "tbl = { a = 1 b = 2 }",
  "tbl = { a = 1, }",
  "tbl = { a = 1,\nb = 2 }",
  "a = 1 2",
  "[other] garbage",
  "n = 01",
  'other = ["a", , "b"]',
  "nested = [{ values = [1e_2] }]",
  'bad = "\\q"',
  'bad = "\\uD800"',
  "a..b = true",
  "a = 1 # bad\u007f",
  "[other]\nx = 1\n[other]\ny = 2",
  "other = { x = 1 }\nother.y = 2",
];

it.effect.each(malformedToml.map((text) => ({ text })))(
  "Codex refuses to append a registration to invalid TOML: $text",
  ({ text }) => Effect.flip(editGlobalEntry({ ...request("codex", text), action: "on" })),
);

it.effect("Codex preserves valid TOML, including dates after array comments, byte for byte", () =>
  Effect.gen(function* () {
    const text = String.raw`dates = [
  # local calendar
  2024-02-29,
  # times
  2024-02-29T12:34:56Z, 2024-02-29 12:34:56.25, 12:34:56, 12:34:56.5,
  { start = 2024-02-29t12:34:56.25-07:30 },
]
[[profiles]]
"user.name" . 'settings' = { enabled = true, levels = [[0xFF, 0o7, 0b11], [1_000, -1.5e+2, inf, nan]] }
escapes = "\u0000\u000B\t\f\U0001F913"
notes = """
line \
  two: "quoted""""
[[profiles]]
notes = '''
[mcp_servers.cutfac]
stay 'literal'''''
`.replaceAll("\n", "\r\n");

    const input = request("codex", text);
    const added = yield* editGlobalEntry({ ...input, action: "on" });
    expect(added.connected).toBe(true);
    expect(added.text.startsWith(text)).toBe(true);
    const removed = yield* editGlobalEntry({ ...input, text: added.text, action: "off" });
    expect(removed.text).toBe(text);
  }),
);

it.effect("Codex checks escaped characters in the actual command before claiming ownership", () =>
  Effect.gen(function* () {
    const input = request("codex", "");
    const added = yield* editGlobalEntry({ ...input, action: "on" });
    const text = added.text.replace("/new/", "/new\\t/");
    const launch = { ...input.launch, command: "/new\t/cutfac" };
    const result = yield* editGlobalEntry({ ...input, launch, text, action: "status" });
    expect(result.connected).toBe(true);
    yield* Effect.flip(
      editGlobalEntry({ ...input, text: text.replace("\\t", "\\u0000"), action: "off" }),
    );
  }),
);

it.effect.each([
  { text: '{"mcp":{"cutfac":{"type":"local","command":["other"]}}}' },
  { text: '{"mcp":{"cutf\\u0061c":{"type":"local","command":["other"]}}}' },
  { text: '{"mcp":{"cutfac":{"type":"local","command":["other"]},"servers":{}}}' },
  { text: '{"mcp":{"servers":{"type":"local","command":["other"]}}}' },
  { text: '{"mcp":{"servers":{"type":/* legacy */"r\\u0065mote","url":"https://example.com",}}}' },
])("OpenCode refuses to shadow or edit a legacy server: $text", ({ text }) =>
  Effect.gen(function* () {
    for (const action of ["on", "auto", "off", "status"] as const)
      yield* Effect.flip(editGlobalEntry({ ...request("opencode", text), action }));
  }),
);

it.effect("OpenCode preserves other legacy servers and checks the requested build name", () =>
  Effect.gen(function* () {
    const legacy =
      '"notes":{"type":"local","command":["other"]},"cutfac-dev":{"type":"local","command":["dev"]}';

    const input = request("opencode", `{"mcp":{${legacy}}}`);
    const added = yield* editGlobalEntry({ ...input, action: "on" });
    expect(added.connected).toBe(true);
    expect(added.text).toContain(legacy);
    yield* Effect.flip(
      editGlobalEntry({ ...input, text: added.text, name: "cutfac-dev", action: "off" }),
    );
  }),
);

it.effect(
  "OpenCode auto respects a disabled v2 server; explicit on keeps comments and other servers",
  () =>
    Effect.gen(function* () {
      const text = `{"mcp":{"servers":{"notes":{}, /* keep */ "cutfac":{
      "type":"local","command":["/old/cutfac", /* arg */ "mcp","--agent","opencode"],
      "disabled":true,"environment":{"CUTFAC_MANAGED":"cutfac"}
    }}}}`;

      const input = request("opencode", text);
      expect(yield* editGlobalEntry({ ...input, action: "auto" })).toEqual({
        text,
        connected: false,
      });
      const result = yield* editGlobalEntry({ ...input, action: "on" });
      expect(result.text).toContain("/* arg */");
      expect(result.text).toContain('"disabled":false');
      expect(result.text).toContain('"/new/cutfac"');
      const off = yield* editGlobalEntry({ ...input, text: result.text, action: "off" });
      expect(off.text).toContain('"notes":{}');
      expect(off.text).toContain("/* keep */");
    }),
);

it.effect("ambiguous keys, malformed documents and unmarked entries are collisions", () =>
  Effect.gen(function* () {
    for (const input of [
      request(
        "claude",
        '{"mcpServers":{"cutfac":{"command":"/new/cutfac","args":["mcp","--agent","claude"]}}}',
      ),
      request("antigravity", '{"mcpServers":{"cutfac":{},"cutf\\u0061c":{}}}'),
      request("opencode", '{"mcp":{"servers":null}}'),
      request("opencode", '{"mcp":{},"m\\u0063p":{}}'),
      request("antigravity", "{} garbage"),
      request("codex", '[mcp_servers.cutfac]\ncommand = "foreign"'),
      request("codex", "broken = ["),
      request(
        "codex",
        `[mcp_servers.cutfac]
command = "/new/cutfac"
args = ["mcp","--agent","codex" "--run"]
env = { CUTFAC_MANAGED = "cutfac" }`,
      ),
    ])
      yield* Effect.flip(editGlobalEntry({ ...input, action: "on" }));
  }),
);
