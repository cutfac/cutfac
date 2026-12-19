import { Effect, Schema } from "effect";

export const USAGE =
  "Usage: bun tools/sse-latency.ts <workspaceRoot> [n=30] [--id 여름-일기] [--wait 600] [--fresh] [--allow-existing]";

export class SseLatencyError extends Schema.TaggedError<SseLatencyError>()("SseLatencyError", {
  message: Schema.String,
}) {}

export const failure = (message: string) => new SseLatencyError({ message });

export const usage = (message: string) => failure(`${message}\n${USAGE}`);

export const labeled = (label: string) => (cause: { readonly message: string }) =>
  failure(`${label}: ${cause.message}`);

export const attempt =
  (label: string) =>
  <A, E extends { readonly message: string }, R = never>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.mapError(labeled(label)));

export const required = <A>(
  value: A | undefined,
  message: string,
): Effect.Effect<A, SseLatencyError> =>
  value === undefined ? Effect.fail(failure(message)) : Effect.succeed(value);

export const integer = (minimum: number, maximum: number) =>
  Schema.decodeUnknownEffect(
    Schema.FiniteFromString.check(Schema.isInt(), Schema.isBetween({ minimum, maximum })),
  );

export type Args = {
  root: string;
  id: string;
  n: number;
  wait: number;
  fresh: boolean;
  allow: boolean;
};

export const parseArgv = Effect.fnUntraced(function* (
  argv: ReadonlyArray<string>,
): Effect.fn.Return<Args, SseLatencyError> {
  let fresh = false;
  let allow = false;
  const flags = new Map<string, string>();
  const positional: Array<string> = [];

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";

    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }

    if (arg === "--fresh") {
      fresh = true;
      continue;
    }

    if (arg === "--allow-existing") {
      allow = true;
      continue;
    }

    if (arg !== "--id" && arg !== "--wait" && arg !== "--n")
      return yield* usage(`Unknown option ${arg}`);

    flags.set(arg, yield* required(argv[index + 1], `${arg} needs a value`));
    index += 1;
  }

  const [rawRoot, rawCount, ...rest] = positional;

  if (rawRoot === undefined || rawRoot === "") return yield* usage("Missing workspace root");

  if (rest.length > 0) return yield* usage("Too many arguments");

  if (fresh && allow) return yield* usage("Choose either --fresh or --allow-existing");

  const rawN = flags.get("--n");
  const rawWait = flags.get("--wait");
  const id = flags.get("--id") ?? "여름-일기";

  if (rawCount !== undefined && rawN !== undefined)
    return yield* usage("Pass n either positionally or with --n, not both");

  if (id === "") return yield* usage("Bad --id");

  const bounded = (min: number, max: number, raw: string, message: string) =>
    integer(min, max)(raw).pipe(Effect.mapError(() => usage(message)));

  const n =
    rawCount === undefined && rawN === undefined
      ? 30
      : yield* bounded(1, 10000, rawCount ?? rawN ?? "", "Bad n (integer 1-10000)");
  const wait =
    rawWait === undefined
      ? 600
      : yield* bounded(0, 600000, rawWait, `Bad --wait ${rawWait} (integer 0-600000)`);

  return { root: rawRoot, id, n, wait, fresh, allow };
});
