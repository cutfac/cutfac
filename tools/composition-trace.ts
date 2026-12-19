// Calibrates the paint-timing display estimate against Chromium trace presentation timestamps.
// @effect-diagnostics strictEffectProvide:off
import { BunServices } from "@effect/platform-bun";
import { Console, Duration, Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Socket } from "effect/socket";

import { connected, failure, labeled, required, TraceError } from "./composition-trace-cdp.ts";
import { parseFrames, parseMeasures, percentile } from "./composition-trace-flow.ts";

const USAGE = "Usage: bun tools/composition-trace.ts <n> [--port 9222] [--wait 500]";

const CATEGORIES = "blink.user_timing,disabled-by-default-devtools.timeline.frame,viz,gpu";

const EVENTS_USED =
  "blink.user_timing cutfac:seek:exact + exact-shown; timeline.frame SubmitCompositorFrameToPresentationCompositorFrame + EndActivateToSubmitCompositorFrame + Activation + EndCommitToActivation + Commit";

const usage = (message: string) => failure(`${message}\n${USAGE}`);

const integer = (minimum: number, maximum?: number) =>
  Schema.decodeUnknownEffect(
    Schema.FiniteFromString.check(
      Schema.isInt(),
      maximum === undefined
        ? Schema.isGreaterThanOrEqualTo(minimum)
        : Schema.isBetween({ minimum, maximum }),
    ),
  );

interface ParsedArgs {
  readonly port: number;
  readonly count: number;
  readonly wait: number;
}

const parseArgv = Effect.fnUntraced(function* (
  argv: ReadonlyArray<string>,
): Effect.fn.Return<ParsedArgs, TraceError> {
  const flags = new Map<string, string>();
  const positional: Array<string> = [];

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";

    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }

    const next = yield* required(argv[index + 1], `${arg} needs a value`);

    if (arg !== "--port" && arg !== "--wait") return yield* usage(`Unknown option ${arg}`);
    flags.set(arg, next);
    index += 1;
  }

  const [rawCount, ...rest] = positional;
  const rawPort = flags.get("--port");
  const rawWait = flags.get("--wait");

  if (rawCount === undefined) return yield* usage("Missing seek count");

  if (rest.length > 0) return yield* usage("Too many arguments");

  const option = (raw: string | undefined, fallback: number, minimum: number, maximum?: number) =>
    raw === undefined
      ? Effect.succeed(fallback)
      : integer(
          minimum,
          maximum,
        )(raw).pipe(Effect.mapError(() => usage(`Bad option value ${raw}`)));

  const port = yield* option(rawPort, 9222, 1, 65535);

  const count = yield* integer(1)(rawCount).pipe(
    Effect.mapError(() => usage(`Bad seek count ${rawCount}`)),
  );

  const wait = yield* option(rawWait, 500, 0);

  return { port, count, wait };
});

const Rect = Schema.Struct({
  left: Schema.Finite,
  right: Schema.Finite,
  top: Schema.Finite,
  bottom: Schema.Finite,
});

interface Row {
  readonly seek: number;
  readonly kind: string;
  readonly firstPaintMs: number;
  readonly shownEstimateMs: number;
  readonly shownActualMs: number;
  readonly errorMs: number;
}

const toMs = (micros: number) => micros / 1000;

const run = Effect.fn("compositionTrace.run")(function* (args: ParsedArgs) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const cdp = yield* connected(args.port);
      const enabled = yield* cdp.evaluate('localStorage.getItem("cutfac.timing") ?? "off"');

      if (enabled !== "1")
        return yield* failure(
          `Timing is not enabled on the page; run "bun tools/composition-timing.ts enable --port ${args.port}" first`,
        );

      const rectText = yield* cdp.evaluate(
        `JSON.stringify((() => { const element = document.querySelector("[data-grip]"); if (element === null) return null; const rect = element.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }; })())`,
      );

      if (rectText === undefined) return yield* failure("The page returned no ruler rectangle");

      const rect = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.NullOr(Rect)))(
        rectText,
      ).pipe(Effect.mapError(labeled("Cannot decode ruler rectangle")));

      if (rect === null) return yield* failure("No [data-grip] ruler on the page");
      yield* cdp.evaluate('performance.clearMeasures(); "ok"');
      yield* cdp.send("Tracing.start", { categories: CATEGORIES, transferMode: "ReportEvents" });

      const y = (rect.top + rect.bottom) / 2;

      for (let index = 0; index < args.count; index++) {
        const fraction = (0.5 + index * 0.6180339887) % 1;
        const x = rect.left + 2 + fraction * (rect.right - rect.left - 4);

        yield* cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        yield* cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
        yield* Effect.sleep(Duration.millis(args.wait));
      }

      yield* cdp.send("Tracing.end", {});
      yield* cdp.waitTracingComplete;

      const events = yield* cdp.events;
      const measures = parseMeasures(events);
      const frames = parseFrames(events);
      const exacts = measures.filter((measure) => measure.name === "cutfac:seek:exact");
      const showns = measures.filter((measure) => measure.name === "cutfac:seek:exact-shown");

      if (exacts.length === 0) return yield* failure("No cutfac:seek:exact measures were traced");

      if (exacts.length !== showns.length)
        return yield* failure(
          `Found ${exacts.length} exact seeks but ${showns.length} shown estimates`,
        );

      const rows: Array<Row> = [];

      for (const [index, exact] of exacts.entries()) {
        const shown = showns[index];

        if (shown === undefined || Math.abs(shown.start - exact.start) > 1000)
          return yield* failure(`Seek ${index + 1} has no matching shown estimate`);

        const frame = frames.find(
          (candidate) => candidate.commit !== undefined && candidate.commit >= exact.end,
        );

        if (frame === undefined)
          return yield* failure(
            `Seek ${index + 1} has no traced frame commit after its paint; increase --wait`,
          );
        rows.push({
          seek: index + 1,
          kind: exact.kind,
          firstPaintMs: toMs(exact.end - exact.start),
          shownEstimateMs: toMs(shown.end - exact.start),
          shownActualMs: toMs(frame.actual - exact.start),
          errorMs: toMs(frame.actual - shown.end),
        });
      }

      const csv = [
        "seek,kind,firstPaintMs,shownEstimateMs,shownActualMs,errorMs",
        ...rows.map((row) =>
          [
            String(row.seek),
            row.kind,
            row.firstPaintMs.toFixed(2),
            row.shownEstimateMs.toFixed(2),
            row.shownActualMs.toFixed(2),
            row.errorMs.toFixed(2),
          ].join(","),
        ),
      ].join("\n");

      yield* Console.log(csv);

      const errors = rows.map((row) => row.errorMs);

      yield* Console.error(`# events: ${EVENTS_USED}`);
      yield* Console.error(
        "# errorMs = actual presentation - shown estimate (positive = estimate early)",
      );
      yield* Console.error("metric,n,p50,p95,max");
      yield* Console.error(
        [
          "errorMs",
          String(errors.length),
          percentile(errors, 50).toFixed(2),
          percentile(errors, 95).toFixed(2),
          Math.max(...errors).toFixed(2),
        ].join(","),
      );
    }),
  );
});

const code = await Effect.runPromise(
  Effect.gen(function* () {
    yield* run(yield* parseArgv(Bun.argv.slice(2)));

    return 0;
  }).pipe(
    Effect.catchTag("TraceError", (error) => Effect.as(Console.error(error.message), 1)),
    Effect.provide([
      BunServices.layer,
      FetchHttpClient.layer,
      Socket.layerWebSocketConstructorGlobal,
    ]),
  ),
);

process.exit(code);
