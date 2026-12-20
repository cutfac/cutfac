import { Effect, Option, Schema } from "effect";

export const USAGE =
  "Usage: bun tools/planning-timing.ts --port <server port> --cdp <cdp port> --item <item id> [--feedback <id>] [--run-log <file>] [--out file.json]";

export class PlanningTimingError extends Schema.TaggedError<PlanningTimingError>()(
  "PlanningTimingError",
  { message: Schema.String },
) {}

export const failure = (message: string) => new PlanningTimingError({ message });

export const usage = (message: string) => failure(`${message}\n${USAGE}`);

export const labeled = (label: string) => (cause: { readonly message: string }) =>
  failure(`${label}: ${cause.message}`);

export const required = <A>(
  value: A | undefined,
  message: string,
): Effect.Effect<A, PlanningTimingError> =>
  value === undefined ? Effect.fail(failure(message)) : Effect.succeed(value);

const port = Schema.decodeUnknownEffect(
  Schema.FiniteFromString.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(65535),
  ),
);

export type Args = {
  readonly port: number;
  readonly cdp: number;
  readonly item: string;
  readonly feedback: string | undefined;
  readonly runLog: string | undefined;
  readonly out: string | undefined;
};

const KNOWN = new Set(["--port", "--cdp", "--item", "--feedback", "--run-log", "--out"]);

export const parseArgv = Effect.fnUntraced(function* (
  argv: ReadonlyArray<string>,
): Effect.fn.Return<Option.Option<Args>, PlanningTimingError> {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h"))
    return Option.none<Args>();

  const flags = new Map<string, string>();

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";

    if (!KNOWN.has(arg)) return yield* usage(`Unknown option ${arg}`);

    const value = yield* required(argv[index + 1], `${arg} needs a value`);

    flags.set(arg, value);
    index += 1;
  }

  const rawPort = flags.get("--port");
  const rawCdp = flags.get("--cdp");
  const item = flags.get("--item");

  if (rawPort === undefined) return yield* usage("Missing --port");

  if (rawCdp === undefined) return yield* usage("Missing --cdp");

  if (item === undefined || item === "") return yield* usage("Missing --item");

  const portValue = yield* port(rawPort).pipe(
    Effect.mapError(() => usage(`Bad --port ${rawPort}`)),
  );

  const cdp = yield* port(rawCdp).pipe(Effect.mapError(() => usage(`Bad --cdp ${rawCdp}`)));

  return Option.some({
    port: portValue,
    cdp,
    item,
    feedback: flags.get("--feedback"),
    runLog: flags.get("--run-log"),
    out: flags.get("--out"),
  });
});
