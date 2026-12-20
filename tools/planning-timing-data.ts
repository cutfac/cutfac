import { Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { failure, labeled } from "./planning-timing-args.ts";

export const FeedbackTiming = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  requestKey: Schema.optional(Schema.String),
  resolvedAt: Schema.optional(Schema.String),
  run: Schema.optional(
    Schema.Struct({
      startedAt: Schema.String,
      finishedAt: Schema.optional(Schema.String),
    }),
  ),
});

export const VersionTiming = Schema.Struct({
  feedbackId: Schema.String,
  at: Schema.String,
});

export const ItemTiming = Schema.Struct({
  doc: Schema.Struct({ feedback: Schema.Array(FeedbackTiming) }),
  planning: Schema.optional(Schema.Struct({ versions: Schema.Array(VersionTiming) })),
});

export type ItemTiming = typeof ItemTiming.Type;

export const PageTiming = Schema.Struct({
  timeOrigin: Schema.Finite,
  marks: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      startTime: Schema.Finite,
      item: Schema.NullOr(Schema.String),
      revision: Schema.NullOr(Schema.Finite),
    }),
  ),
  measures: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      startTime: Schema.Finite,
      duration: Schema.Finite,
      item: Schema.NullOr(Schema.String),
      feedbackId: Schema.NullOr(Schema.String),
      requestKey: Schema.NullOr(Schema.String),
      revision: Schema.NullOr(Schema.Finite),
      nodes: Schema.NullOr(Schema.Finite),
    }),
  ),
});

export type PageTiming = typeof PageTiming.Type;

type Measure = PageTiming["measures"][number];

export const fetchItemTiming = Effect.fnUntraced(function* (baseUrl: string, itemId: string) {
  const label = "GET /api/item";
  const url = `${baseUrl}/api/item?id=${encodeURIComponent(itemId)}`;

  const response = yield* HttpClient.execute(HttpClientRequest.get(url)).pipe(
    Effect.mapError(labeled(label)),
  );

  const text = yield* response.text.pipe(Effect.mapError(labeled(label)));

  if (response.status < 200 || response.status >= 300)
    return yield* failure(`${label}: HTTP ${response.status}: ${text}`);

  return yield* Schema.decodeEffect(Schema.fromJsonString(ItemTiming))(text).pipe(
    Effect.mapError(labeled("Cannot decode item")),
  );
});

const decodeDate = Schema.decodeUnknownOption(Schema.DateFromString);

const LogEvent = Schema.Struct({ type: Schema.String });

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(LogEvent));

const LOG_LINE = /^(\S+)\s+data:\s*(.*)$/;

export interface RunLogEvent {
  readonly at: number;
  readonly type: string;
}

export const parseMillis = (text: string): number | undefined => {
  const date = decodeDate(text);

  return Option.isSome(date) ? date.value.getTime() : undefined;
};

export function parseRunLog(content: string): Array<RunLogEvent> {
  const events: Array<RunLogEvent> = [];

  for (const line of content.split("\n")) {
    const match = LOG_LINE.exec(line.trim());

    if (match === null) continue;

    const at = decodeDate(match[1] ?? "");
    const event = decodeEvent(match[2] ?? "");

    if (Option.isNone(at) || Option.isNone(event)) continue;

    events.push({ at: at.value.getTime(), type: event.value.type });
  }

  return events.toSorted((left, right) => left.at - right.at);
}

export interface RequestTiming {
  readonly feedbackId: string;
  readonly at: string;
  readonly atMs: number;
  readonly runStartedAt: string | undefined;
  readonly runFinishedAt: string | undefined;
  readonly resolvedAt: string | undefined;
  readonly versionRequestedAt: string | undefined;
  readonly versionCount: number;
  readonly savedAtMs: number | undefined;
  readonly requestKey: string | undefined;
  readonly intakeMs: number | undefined;
  readonly intakeCheckMs: number | undefined;
  readonly flushMs: number | undefined;
  readonly modelMs: number | undefined;
  readonly firstOutputMs: number | undefined;
  readonly firstOutputAtMs: number | undefined;
  readonly displayMs: number | undefined;
  readonly displayCheckMs: number | undefined;
  readonly displayRevision: number | undefined;
  readonly displayNodes: number | undefined;
}

export interface EditSample {
  readonly ms: number;
  readonly nodes: number | undefined;
}

export interface EditSummary {
  readonly count: number;
  readonly p50: number | undefined;
  readonly p95: number | undefined;
  readonly max: number | undefined;
  readonly samples: ReadonlyArray<EditSample>;
}

export interface TimingReport {
  readonly requests: ReadonlyArray<RequestTiming>;
  readonly edits: EditSummary;
  readonly receivedMarks: ReadonlyArray<{
    readonly item: string | null;
    readonly revision: number | null;
    readonly wallMs: number;
  }>;
}

const percentile = (sorted: ReadonlyArray<number>, percent: number): number | undefined => {
  if (sorted.length === 0) return undefined;
  const rank = Math.max(1, Math.ceil((percent / 100) * sorted.length));

  return sorted[rank - 1];
};

const DISPLAY_TOLERANCE = 50;

type FeedbackEntry = ItemTiming["doc"]["feedback"][number];

interface PendingRequest {
  readonly entry: FeedbackEntry;
  readonly atMs: number;
  readonly versionRequestedAt: string | undefined;
  readonly versionCount: number;
  readonly savedAtMs: number | undefined;
  readonly intake: Measure | undefined;
  readonly flush: Measure | undefined;
}

export function joinTiming(input: {
  readonly itemId: string;
  readonly item: ItemTiming;
  readonly page: PageTiming;
  readonly events: ReadonlyArray<RunLogEvent>;
  readonly feedback: string | undefined;
}): TimingReport {
  const { itemId, item, page, events, feedback } = input;
  const measures = page.measures;
  const wallStart = (measure: Measure) => page.timeOrigin + measure.startTime;
  const wallEnd = (measure: Measure) => page.timeOrigin + measure.startTime + measure.duration;
  const used = new Set<Measure>();
  const intakes = measures.filter((measure) => measure.name === "cutfac:planning:intake");

  const displays = measures
    .filter((measure) => measure.name === "cutfac:planning:display" && measure.item === itemId)
    .toSorted((left, right) => left.startTime - right.startTime);

  const entries = item.doc.feedback
    .flatMap((entry) => {
      const atMs = parseMillis(entry.at);

      return atMs === undefined ? [] : [{ entry, atMs }];
    })
    .filter(({ entry }) => feedback === undefined || entry.id === feedback)
    .toSorted((left, right) => left.atMs - right.atMs);

  const pending: Array<PendingRequest> = [];

  for (const { entry, atMs } of entries) {
    const versions = (item.planning?.versions ?? [])
      .filter((version) => version.feedbackId === entry.id)
      .flatMap((version) => {
        const ms = parseMillis(version.at);

        return ms === undefined ? [] : [{ at: version.at, ms }];
      })
      .toSorted((left, right) => left.ms - right.ms);

    const resolvedMs = entry.resolvedAt === undefined ? undefined : parseMillis(entry.resolvedAt);

    const finishedMs =
      entry.run?.finishedAt === undefined ? undefined : parseMillis(entry.run.finishedAt);

    const savedAtMs = resolvedMs ?? finishedMs;

    const matched = intakes
      .filter((measure) => !used.has(measure) && measure.feedbackId === entry.id)
      .toSorted((left, right) => Math.abs(wallEnd(left) - atMs) - Math.abs(wallEnd(right) - atMs));

    const intake = matched[0];

    if (intake !== undefined) used.add(intake);

    const explicit = feedback === entry.id;

    const realRequest =
      intake !== undefined || entry.run !== undefined || entry.requestKey !== undefined;

    if (!realRequest && !explicit) continue;

    const flush =
      intake === undefined
        ? undefined
        : measures.find(
            (measure) =>
              measure.name === "cutfac:planning:flush" &&
              Math.abs(measure.startTime - intake.startTime) < 1e-6,
          );

    pending.push({
      entry,
      atMs,
      versionRequestedAt: versions[0]?.at,
      versionCount: versions.length,
      savedAtMs,
      intake,
      flush,
    });
  }

  const requests: Array<RequestTiming> = [];

  for (let index = 0; index < pending.length; index++) {
    const current = pending[index];

    if (current === undefined) continue;

    const { entry, atMs, intake, flush, savedAtMs } = current;
    const next = pending[index + 1];
    const upper = next === undefined ? undefined : (next.savedAtMs ?? next.atMs);

    const display =
      intake === undefined || savedAtMs === undefined
        ? undefined
        : displays.find(
            (measure) =>
              !used.has(measure) &&
              wallStart(measure) >= savedAtMs - DISPLAY_TOLERANCE &&
              (upper === undefined || wallStart(measure) < upper),
          );

    if (display !== undefined) used.add(display);

    const intakeStart = intake === undefined ? undefined : wallStart(intake);
    const runStartMs = entry.run === undefined ? undefined : parseMillis(entry.run.startedAt);

    const runFinishMs =
      entry.run?.finishedAt === undefined ? undefined : parseMillis(entry.run.finishedAt);

    const windowStart = Math.max(atMs, runStartMs ?? atMs);

    const output = events.find(
      (event) =>
        (event.type === "text" || event.type === "tool") &&
        event.at >= windowStart &&
        (runFinishMs === undefined || event.at <= runFinishMs),
    );

    requests.push({
      feedbackId: entry.id,
      at: entry.at,
      atMs,
      runStartedAt: entry.run?.startedAt,
      runFinishedAt: entry.run?.finishedAt,
      resolvedAt: entry.resolvedAt,
      versionRequestedAt: current.versionRequestedAt,
      versionCount: current.versionCount,
      savedAtMs,
      requestKey: intake?.requestKey ?? undefined,
      intakeMs: intake?.duration,
      intakeCheckMs: intakeStart === undefined ? undefined : atMs - intakeStart,
      flushMs: flush?.duration,
      modelMs: savedAtMs === undefined ? undefined : savedAtMs - atMs,
      firstOutputMs: output === undefined ? undefined : output.at - atMs,
      firstOutputAtMs: output?.at,
      displayMs: display?.duration,
      displayCheckMs:
        display === undefined || savedAtMs === undefined ? undefined : wallEnd(display) - savedAtMs,
      displayRevision: display?.revision ?? undefined,
      displayNodes: display?.nodes ?? undefined,
    });
  }

  const samples = measures
    .filter((measure) => measure.name === "cutfac:canvas:edit")
    .map((measure) => ({ ms: measure.duration, nodes: measure.nodes ?? undefined }));

  const values = samples.map((sample) => sample.ms).toSorted((left, right) => left - right);

  const receivedMarks = page.marks
    .filter((mark) => mark.name === "cutfac:planning:received" && mark.item === itemId)
    .map((mark) => ({
      item: mark.item,
      revision: mark.revision,
      wallMs: page.timeOrigin + mark.startTime,
    }));

  return {
    requests,
    receivedMarks,
    edits: {
      count: values.length,
      p50: percentile(values, 50),
      p95: percentile(values, 95),
      max: values.at(-1),
      samples,
    },
  };
}
