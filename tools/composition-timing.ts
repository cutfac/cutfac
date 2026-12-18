// Collects Cutfac's browser paint measures through the Chrome DevTools Protocol.
// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import { Console, Duration, Effect, FileSystem, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Socket } from "effect/socket";

import { connect } from "./composition-cdp.ts";

const USAGE =
    "Usage: bun tools/composition-timing.ts <enable|disable|clear|read|seek n|switch idA idB n> [--port 9222] [--out file.csv] [--wait ms]",
  DEFAULT_SEEK_WAIT = 500,
  DEFAULT_SWITCH_WAIT = 1000;

class TimingError extends Schema.TaggedError<TimingError>()("TimingError", {
  message: Schema.String,
}) {}

const failure = (message: string) => new TimingError({ message }),
  usage = (message: string) => failure(`${message}\n${USAGE}`),
  labeled = (label: string) => (cause: { readonly message: string }) =>
    failure(`${label}: ${cause.message}`),
  required = (value: string | undefined, message: string): Effect.Effect<string, TimingError> =>
    value === undefined ? Effect.fail(failure(message)) : Effect.succeed(value),
  integer = (minimum: number, maximum?: number) =>
    Schema.decodeUnknownEffect(
      Schema.FiniteFromString.check(
        Schema.isInt(),
        maximum === undefined
          ? Schema.isGreaterThanOrEqualTo(minimum)
          : Schema.isBetween({ minimum, maximum }),
      ),
    );

type ParsedArgs = {
  readonly port: number;
  readonly out: string | undefined;
  readonly command:
    | { readonly kind: "enable" | "disable" | "clear" | "read" }
    | { readonly kind: "seek"; readonly count: number; readonly wait: number }
    | {
        readonly kind: "switch";
        readonly ids: readonly [string, string];
        readonly count: number;
        readonly wait: number;
      };
};

const parseArgv = Effect.fnUntraced(function* (
  argv: ReadonlyArray<string>,
): Effect.fn.Return<ParsedArgs, TimingError> {
  const flags = new Map<string, string>(),
    positional: Array<string> = [];

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";

    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }

    const next = yield* required(argv[index + 1], `${arg} needs a value`);

    if (arg !== "--port" && arg !== "--out" && arg !== "--wait")
      return yield* usage(`Unknown option ${arg}`);
    flags.set(arg, next);
    index += 1;
  }

  const rawPort = flags.get("--port"),
    rawWait = flags.get("--wait"),
    out = flags.get("--out"),
    [command, ...rest] = positional;

  const port =
    rawPort === undefined
      ? 9222
      : yield* integer(
          1,
          65535,
        )(rawPort).pipe(Effect.mapError(() => usage(`Bad --port ${rawPort}`)));

  const wait =
    rawWait === undefined
      ? undefined
      : yield* integer(0)(rawWait).pipe(Effect.mapError(() => usage(`Bad --wait ${rawWait}`)));

  if (command === "enable" || command === "disable" || command === "clear" || command === "read") {
    if (rest.length > 0) return yield* usage(`${command} takes no arguments`);

    return { port, out, command: { kind: command } };
  }

  if (command === "seek" || command === "switch") {
    const expected = command === "seek" ? 1 : 3;

    if (rest.length !== expected)
      return yield* usage(command === "seek" ? "seek <n>" : "switch <idA> <idB> <n>");

    const raw = rest[expected - 1] ?? "";

    const count = yield* integer(1)(raw).pipe(
      Effect.mapError(() => usage(`Bad ${command} count ${raw}`)),
    );

    if (command === "seek")
      return { port, out, command: { kind: "seek", count, wait: wait ?? DEFAULT_SEEK_WAIT } };

    return {
      port,
      out,
      command: {
        kind: "switch",
        ids: [rest[0] ?? "", rest[1] ?? ""],
        count,
        wait: wait ?? DEFAULT_SWITCH_WAIT,
      },
    };
  }

  return yield* usage(command === undefined ? "Missing command" : `Unknown command ${command}`);
});

const run = Effect.fn("compositionTiming.run")(function* (args: ParsedArgs) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const { send, evaluate } = yield* connect(args.port),
        codec = {
          measures: Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.Array(
                Schema.Struct({
                  name: Schema.String,
                  duration: Schema.Finite,
                  kind: Schema.String,
                  reused: Schema.NullOr(Schema.Finite),
                  shots: Schema.NullOr(Schema.Finite),
                }),
              ),
            ),
          ),
          rect: Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.NullOr(
                Schema.Struct({
                  left: Schema.Finite,
                  right: Schema.Finite,
                  top: Schema.Finite,
                  bottom: Schema.Finite,
                }),
              ),
            ),
          ),
        };

      switch (args.command.kind) {
        case "enable":
          yield* evaluate(
            'localStorage.setItem("cutfac.timing", "1"); void setTimeout(() => location.reload(), 0);',
          );
          break;
        case "disable":
          yield* evaluate(
            'localStorage.removeItem("cutfac.timing"); void setTimeout(() => location.reload(), 0);',
          );
          break;
        case "clear":
          yield* evaluate("performance.clearMeasures();");
          break;
        case "read": {
          const text = yield* required(
            yield* evaluate(
              `JSON.stringify(performance.getEntriesByType("measure").filter((entry) => entry.name.startsWith("cutfac:")).map((entry) => ({ name: entry.name, duration: entry.duration, kind: entry.detail?.kind ?? "", reused: entry.detail?.reused ?? null, shots: entry.detail?.shots ?? null })))`,
            ),
            "The page returned no measures",
          );

          const measures = yield* codec
            .measures(text)
            .pipe(Effect.mapError(labeled("Cannot decode measures")));

          const rows = measures.map((entry) =>
            [
              entry.name,
              entry.kind,
              entry.duration.toFixed(2),
              entry.reused === null ? "" : String(entry.reused),
              entry.shots === null ? "" : String(entry.shots),
            ].join(","),
          );

          const csv = ["name,kind,ms,reused,shots", ...rows].join("\n");

          if (args.out === undefined) {
            yield* Console.log(csv);
          } else {
            const fs = yield* FileSystem.FileSystem;
            yield* fs
              .writeFileString(args.out, `${csv}\n`)
              .pipe(Effect.mapError(labeled(`Cannot write ${args.out}`)));
          }

          const groups = new Map<string, Array<number>>();

          for (const entry of measures) {
            const key = `${entry.name}\u0000${entry.kind}`,
              group = groups.get(key);

            if (group === undefined) groups.set(key, [entry.duration]);
            else group.push(entry.duration);
          }

          const summary = [...groups.keys()].toSorted().map((key) => {
            const [name = "", kind = ""] = key.split("\u0000"),
              values = (groups.get(key) ?? []).toSorted((left, right) => left - right);

            const at = (percent: number) =>
              (
                values[
                  Math.min(values.length, Math.max(1, Math.ceil((percent / 100) * values.length))) -
                    1
                ] ?? 0
              ).toFixed(2);

            return [
              name,
              kind,
              String(values.length),
              at(50),
              at(95),
              (values.at(-1) ?? 0).toFixed(2),
            ].join(",");
          });

          yield* Console.error(["name,kind,n,p50,p95,max", ...summary].join("\n"));
          break;
        }

        case "seek": {
          const rectText = yield* required(
            yield* evaluate(
              `JSON.stringify((() => { const element = document.querySelector("[data-grip]"); if (element === null) return null; const rect = element.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }; })())`,
            ),
            "The page returned no ruler rectangle",
          );

          const rect = yield* codec
            .rect(rectText)
            .pipe(Effect.mapError(labeled("Cannot decode ruler rectangle")));

          if (rect === null) return yield* failure("No [data-grip] ruler on the page");

          const y = (rect.top + rect.bottom) / 2,
            { count, wait } = args.command;

          for (let index = 0; index < count; index++) {
            const fraction = (0.5 + index * 0.6180339887) % 1,
              x = rect.left + 2 + fraction * (rect.right - rect.left - 4);

            yield* send("Input.dispatchMouseEvent", {
              type: "mousePressed",
              x,
              y,
              button: "left",
              buttons: 1,
              clickCount: 1,
            });
            yield* send("Input.dispatchMouseEvent", {
              type: "mouseReleased",
              x,
              y,
              button: "left",
              buttons: 0,
              clickCount: 1,
            });

            if (index < count - 1) yield* Effect.sleep(Duration.millis(wait));
          }

          break;
        }

        case "switch": {
          const { ids, count, wait } = args.command;

          for (let index = 0; index < count; index++) {
            const id = index % 2 === 0 ? ids[0] : ids[1];

            yield* evaluate(
              `location.hash = "#/item/" + encodeURIComponent(${JSON.stringify(id)})`,
            );

            if (index < count - 1) yield* Effect.sleep(Duration.millis(wait));
          }

          break;
        }
      }
    }),
  );
});

const code = await Effect.runPromise(
  Effect.gen(function* () {
    yield* run(yield* parseArgv(Bun.argv.slice(2)));

    return 0;
  }).pipe(
    Effect.catchTag(["TimingError", "CdpError"], (error) =>
      Effect.as(Console.error(error.message), 1),
    ),
    Effect.provide([
      BunServices.layer,
      FetchHttpClient.layer,
      Socket.layerWebSocketConstructorGlobal,
    ]),
  ),
);

process.exit(code);
