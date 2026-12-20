// Reports intake, model, first-output and display timing for board planning requests.
// @effect-diagnostics strictEffectProvide:off
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Clock, Console, Effect, FileSystem, Option, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Socket } from "effect/socket";

import { connect } from "./composition-cdp.ts";
import { USAGE, labeled, parseArgv, required, type Args } from "./planning-timing-args.ts";
import {
  PageTiming,
  fetchItemTiming,
  joinTiming,
  parseRunLog,
  type RequestTiming,
  type TimingReport,
} from "./planning-timing-data.ts";

const PAGE_TIMING = `JSON.stringify({
  timeOrigin: performance.timeOrigin,
  marks: performance.getEntriesByType("mark").filter((entry) => entry.name.startsWith("cutfac:planning:")).map((entry) => ({
    name: entry.name,
    startTime: entry.startTime,
    item: typeof entry.detail?.item === "string" ? entry.detail.item : null,
    revision: typeof entry.detail?.revision === "number" ? entry.detail.revision : null,
  })),
  measures: performance.getEntriesByType("measure").filter((entry) => entry.name.startsWith("cutfac:planning:") || entry.name.startsWith("cutfac:canvas:")).map((entry) => ({
    name: entry.name,
    startTime: entry.startTime,
    duration: entry.duration,
    item: typeof entry.detail?.item === "string" ? entry.detail.item : null,
    feedbackId: typeof entry.detail?.feedbackId === "string" ? entry.detail.feedbackId : null,
    requestKey: typeof entry.detail?.requestKey === "string" ? entry.detail.requestKey : null,
    revision: typeof entry.detail?.revision === "number" ? entry.detail.revision : null,
    nodes: typeof entry.detail?.nodes === "number" ? entry.detail.nodes : null,
  })),
})`;

const fixed = (value: number | undefined) => (value === undefined ? "" : value.toFixed(2));

const table = (report: TimingReport) => {
  const columns: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["feedback", report.requests.map((request) => request.feedbackId)],
    ["intake", report.requests.map((request) => fixed(request.intakeMs))],
    ["intakeCheck", report.requests.map((request) => fixed(request.intakeCheckMs))],
    ["flush", report.requests.map((request) => fixed(request.flushMs))],
    ["model", report.requests.map((request) => fixed(request.modelMs))],
    ["firstOutput", report.requests.map((request) => fixed(request.firstOutputMs))],
    ["display", report.requests.map((request) => fixed(request.displayMs))],
    ["displayCheck", report.requests.map((request) => fixed(request.displayCheckMs))],
    ["revision", report.requests.map((request) => request.displayRevision?.toString() ?? "")],
  ];

  const widths = columns.map(([name, values]) =>
    Math.max(name.length, ...values.map((value) => value.length)),
  );

  const row = (cells: ReadonlyArray<string>) =>
    cells
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();

  const lines = [
    row(columns.map(([name]) => name)),
    ...report.requests.map((_: RequestTiming, index: number) =>
      row(columns.map(([, values]) => values[index] ?? "")),
    ),
  ];

  return lines.join("\n");
};

const editLine = (report: TimingReport) =>
  `canvas:edit n=${report.edits.count} p50=${fixed(report.edits.p50)} p95=${fixed(report.edits.p95)} max=${fixed(report.edits.max)}`;

const run = Effect.fn("planningTiming.run")(function* (args: Args) {
  const fs = yield* FileSystem.FileSystem;
  const baseUrl = `http://127.0.0.1:${args.port}`;
  const prefix = `${baseUrl}/`;
  const item = yield* fetchItemTiming(baseUrl, args.item);

  const events =
    args.runLog === undefined
      ? []
      : parseRunLog(
          yield* fs
            .readFileString(args.runLog)
            .pipe(Effect.mapError(labeled(`Cannot read ${args.runLog}`))),
        );

  const page = yield* Effect.scoped(
    Effect.gen(function* () {
      const { evaluate } = yield* connect(args.cdp, (candidate) =>
        candidate.url.startsWith(prefix),
      );

      const text = yield* required(
        yield* evaluate(PAGE_TIMING),
        "The page returned no timing entries",
      );

      return yield* Schema.decodeEffect(Schema.fromJsonString(PageTiming))(text).pipe(
        Effect.mapError(labeled("Cannot decode page timing")),
      );
    }),
  );

  const report = joinTiming({
    itemId: args.item,
    item,
    page,
    events,
    feedback: args.feedback,
  });

  if (args.feedback !== undefined && report.requests.length === 0)
    return yield* labeled("No matching feedback")({
      message: `${args.feedback} is not a feedback entry on ${args.item}`,
    });

  yield* Console.log(table(report));
  yield* Console.log(editLine(report));

  if (args.out !== undefined) {
    const payload = {
      item: args.item,
      port: args.port,
      timeOrigin: page.timeOrigin,
      generatedAt: yield* Clock.currentTimeMillis,
      requests: report.requests,
      canvasEdits: report.edits,
      receivedMarks: report.receivedMarks,
    };

    yield* fs
      .writeFileString(args.out, `${JSON.stringify(payload, null, 2)}\n`)
      .pipe(Effect.mapError(labeled(`Cannot write ${args.out}`)));
  }
});

BunRuntime.runMain(
  Effect.gen(function* () {
    const parsed = yield* parseArgv(Bun.argv.slice(2));

    if (Option.isNone(parsed)) {
      yield* Console.log(USAGE);

      return;
    }

    yield* run(parsed.value);
  }).pipe(
    Effect.catchTag(["PlanningTimingError", "CdpError"], (error) =>
      Effect.andThen(Console.error(error.message), Effect.fail(error)),
    ),
    Effect.provide([
      BunServices.layer,
      FetchHttpClient.layer,
      Socket.layerWebSocketConstructorGlobal,
    ]),
  ),
  { disableErrorReporting: true },
);
