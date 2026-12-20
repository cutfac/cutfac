// Audits, from workspace files only, that a production used only what the board selected.
// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import { Console, Effect, Path } from "effect";

import { Workspace } from "../src/core/workspace.ts";
import { type Arguments, runAudit } from "./production-provenance-audit.ts";
import type { AuditReport } from "./production-provenance-core.ts";
import { ToolError } from "./production-provenance-files.ts";

const USAGE = [
  'Usage: bun tools/production-provenance.ts --workspace <dir> --item <item id> --feedback <production feedback id> [--avoid "<phrase>"]... [--json]',
].join("\n");

const fail = (message: string) => new ToolError({ message });

const parseArgs = Effect.fn("productionProvenance.args")(function* (argv: ReadonlyArray<string>) {
  let workspace: string | undefined;
  let item: string | undefined;
  let feedback: string | undefined;
  let json = false;
  const avoid: Array<string> = [];

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";

    if (arg === "--json") {
      json = true;
      continue;
    }

    if (arg === "--workspace" || arg === "--item" || arg === "--feedback" || arg === "--avoid") {
      const value = argv[index + 1];

      if (value === undefined) return yield* fail(`${arg} needs a value\n${USAGE}`);
      index++;

      if (arg === "--workspace") workspace = value;
      else if (arg === "--item") item = value;
      else if (arg === "--feedback") feedback = value;
      else {
        const phrase = value.trim();

        if (phrase === "") return yield* fail(`--avoid phrase cannot be empty\n${USAGE}`);
        avoid.push(phrase);
      }

      continue;
    }

    return yield* fail(`${arg} is not an option\n${USAGE}`);
  }

  if (workspace === undefined || item === undefined || feedback === undefined)
    return yield* fail(USAGE);

  return { workspace, item, feedback, avoid, json } satisfies Arguments;
});

const printReport = Effect.fn("productionProvenance.print")(function* (report: AuditReport) {
  yield* Console.log(`Production provenance: item ${report.item} feedback ${report.feedback}`);

  for (const rule of report.rules) {
    yield* Console.log(`${rule.rule} ${rule.name}: ${rule.status}`);

    for (const line of rule.evidence) yield* Console.log(`  - ${line}`);
  }

  yield* Console.log(report.ok ? "Result: PASS" : "Result: FAIL");
});

const run = Effect.fn("productionProvenance.run")(function* (args: Arguments) {
  const report = yield* runAudit(args);

  if (args.json) yield* Console.log(JSON.stringify(report, null, 2));
  else yield* printReport(report);

  return report.ok ? 0 : 1;
});

const execute = Effect.gen(function* () {
  const args = yield* parseArgs(Bun.argv.slice(2));
  const path = yield* Path.Path;

  return yield* run(args).pipe(Effect.provide(Workspace.layer(path.resolve(args.workspace))));
});

const code = await Effect.runPromise(
  execute.pipe(
    Effect.catchTag("ToolError", (error) => Effect.as(Console.error(error.message), 1)),
    Effect.provide(BunServices.layer),
  ),
);

process.exit(code);
