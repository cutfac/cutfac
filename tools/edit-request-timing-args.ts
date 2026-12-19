import { Effect, Schema } from "effect";

export const USAGE =
  "Usage: bun tools/edit-request-timing.ts --tree <tree> --out <output> [--n 20]";

export class ToolError extends Schema.TaggedError<ToolError>()("ToolError", {
  message: Schema.String,
}) {}

export const failure = (message: string) => new ToolError({ message });

export const usage = (message: string) => failure(`${message}\n${USAGE}`);

export const labeled = (label: string) => (cause: { readonly message: string }) =>
  failure(`${label}: ${cause.message}`);

const integer = Schema.decodeUnknownEffect(
  Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
);

export type ParsedArgs = { readonly tree: string; readonly out: string; readonly count: number };

export const parseArgv = Effect.fnUntraced(function* (argv: ReadonlyArray<string>) {
  const flags = new Map<string, string>();

  for (let index = 0; index < argv.length; index += 2) {
    const arg = argv[index] ?? "";
    const value = argv[index + 1];

    if (arg !== "--tree" && arg !== "--out" && arg !== "--n")
      return yield* usage(`${arg} is not an option`);

    if (value === undefined) return yield* usage(`${arg} needs a value`);
    flags.set(arg, value);
  }

  const tree = flags.get("--tree");
  const out = flags.get("--out");
  const raw = flags.get("--n") ?? "20";

  if (tree === undefined || out === undefined) return yield* failure(USAGE);
  const count = yield* integer(raw).pipe(Effect.mapError(() => usage(`Bad --n ${raw}`)));

  return { tree, out, count };
});
