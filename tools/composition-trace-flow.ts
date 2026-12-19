// Trace event schemas and flow matching for tools/composition-trace.ts.
import { Option, Schema } from "effect";

const TOLERANCE = 100;

export const TraceEvent = Schema.Struct({
  cat: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  ph: Schema.optional(Schema.String),
  ts: Schema.optional(Schema.Finite),
  pid: Schema.optional(Schema.Finite),
  tid: Schema.optional(Schema.Finite),
  id2: Schema.optional(Schema.Json),
  args: Schema.optional(Schema.Json),
});

export type TraceEvent = typeof TraceEvent.Type;

export interface Measure {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly kind: string;
}

export interface Frame {
  readonly submit: number;
  readonly actual: number;
  readonly commit: number | undefined;
}

const MeasureArgs = Schema.Struct({ detail: Schema.optional(Schema.String) });

const MeasureDetail = Schema.Struct({ kind: Schema.String });

const FlowId = Schema.Struct({ local: Schema.String });

const decodeMeasureArgs = Schema.decodeUnknownOption(MeasureArgs);

const decodeDetail = Schema.decodeUnknownOption(Schema.fromJsonString(MeasureDetail));

const decodeFlowId = Schema.decodeUnknownOption(FlowId);

const kindOf = (detail: string | undefined) =>
  detail === undefined
    ? ""
    : Option.match(decodeDetail(detail), {
        onSome: (value) => value.kind,
        onNone: () => "",
      });

const flowIdOf = (event: TraceEvent) =>
  Option.getOrUndefined(decodeFlowId(event.id2 ?? null))?.local;

export function parseMeasures(events: ReadonlyArray<TraceEvent>): Array<Measure> {
  const begins = new Map<string, { readonly ts: number; readonly detail: string | undefined }>();
  const measures: Array<Measure> = [];

  for (const event of events) {
    if (event.cat !== "blink.user_timing" || event.ts === undefined) continue;

    if (event.name !== "cutfac:seek:exact" && event.name !== "cutfac:seek:exact-shown") continue;
    const key = `${event.pid ?? ""}:${event.tid ?? ""}:${flowIdOf(event) ?? ""}`;

    if (event.ph === "b") {
      const detail = Option.getOrUndefined(decodeMeasureArgs(event.args ?? null))?.detail;

      begins.set(key, { ts: event.ts, detail });
    } else if (event.ph === "e") {
      const begin = begins.get(key);

      if (begin === undefined) continue;
      begins.delete(key);
      measures.push({
        name: event.name,
        start: begin.ts,
        end: event.ts,
        kind: kindOf(begin.detail),
      });
    }
  }

  return measures.toSorted((left, right) => left.start - right.start);
}

const SUBMIT = "SubmitCompositorFrameToPresentationCompositorFrame";

const END_ACTIVATE = "EndActivateToSubmitCompositorFrame";

const ACTIVATION = "Activation";

const END_COMMIT_ACTIVATION = "EndCommitToActivation";

const COMMIT = "Commit";

const FLOW_NAMES = new Set([SUBMIT, END_ACTIVATE, ACTIVATION, END_COMMIT_ACTIVATION, COMMIT]);

const CHAIN_STEPS = [
  END_ACTIVATE,
  "e",
  END_ACTIVATE,
  "b",
  ACTIVATION,
  "e",
  ACTIVATION,
  "b",
  END_COMMIT_ACTIVATION,
  "e",
  END_COMMIT_ACTIVATION,
  "b",
  COMMIT,
  "e",
  COMMIT,
  "b",
] as const;

const flowKey = (pid: number, tid: number, name: string, ph: string, id: string) =>
  `${pid}:${tid}:${name}:${ph}:${id}`;

export function parseFrames(events: ReadonlyArray<TraceEvent>): Array<Frame> {
  const flows = new Map<string, Array<TraceEvent>>();

  for (const event of events) {
    if (event.ts === undefined || event.ph === undefined || event.name === undefined) continue;

    if (!FLOW_NAMES.has(event.name)) continue;
    const id = flowIdOf(event);

    if (id === undefined) continue;

    const key = flowKey(event.pid ?? 0, event.tid ?? 0, event.name, event.ph, id);
    const list = flows.get(key);

    if (list === undefined) flows.set(key, [event]);
    else list.push(event);
  }

  for (const list of flows.values()) list.sort((left, right) => (left.ts ?? 0) - (right.ts ?? 0));

  const listOf = (pid: number, tid: number, name: string, ph: "b" | "e", id: string) =>
    flows.get(flowKey(pid, tid, name, ph, id)) ?? [];

  const before = (list: ReadonlyArray<TraceEvent>, ts: number) =>
    list.findLast((event) => (event.ts ?? 0) <= ts);

  const near = (list: ReadonlyArray<TraceEvent>, ts: number) => {
    let found: TraceEvent | undefined;
    let distance = TOLERANCE;

    for (const event of list) {
      const delta = Math.abs((event.ts ?? 0) - ts);

      if (delta <= distance) {
        distance = delta;
        found = event;
      }
    }

    return found;
  };

  const commitStart = (pid: number, tid: number, id: string, submit: number) => {
    let ts = submit;

    for (let step = 0; step < CHAIN_STEPS.length; step += 2) {
      const name = CHAIN_STEPS[step] ?? "";
      const ph = CHAIN_STEPS[step + 1] ?? "e";

      const event =
        ph === "e"
          ? near(listOf(pid, tid, name, "e", id), ts)
          : before(listOf(pid, tid, name, "b", id), ts);

      if (event?.ts === undefined) return undefined;
      ts = event.ts;
    }

    return ts;
  };

  const frames = new Map<number, Frame>();

  for (const [key, begins] of flows) {
    const [pidText = "", tidText = "", name, ph, id = ""] = key.split(":");

    if (name !== SUBMIT || ph !== "b") continue;

    const pid = Number(pidText);
    const tid = Number(tidText);
    const ends = listOf(pid, tid, SUBMIT, "e", id);

    for (const [index, begin] of begins.entries()) {
      const end = ends[index];

      if (begin.ts === undefined || end?.ts === undefined || end.ts <= begin.ts) continue;

      const commit = commitStart(pid, tid, id, begin.ts);
      const previous = frames.get(begin.ts);

      if (previous === undefined || (previous.commit === undefined && commit !== undefined))
        frames.set(begin.ts, { submit: begin.ts, actual: end.ts, commit });
    }
  }

  return [...frames.values()].toSorted((left, right) => left.submit - right.submit);
}

export function percentile(values: ReadonlyArray<number>, percent: number) {
  const sorted = values.toSorted((left, right) => left - right);

  const index =
    Math.min(sorted.length, Math.max(1, Math.ceil((percent / 100) * sorted.length))) - 1;

  return sorted[index] ?? 0;
}
