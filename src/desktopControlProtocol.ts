import { Schema } from "effect";

import { byteLength, MAX_FILE_NAME_BYTES } from "./core/fileName.ts";
import { FrameBox, insideFrame } from "./core/schemaFields.ts";

export const BACKGROUND_LAUNCH_FLAG = "--background-launch";

export class ControlError extends Schema.TaggedError<ControlError>()("ControlError", {
  message: Schema.String,
  unavailable: Schema.optionalKey(Schema.Boolean),
}) {}

const printable = Schema.isPattern(/^[^\p{Cc}\p{Cs}]+$/u);

const label = Schema.String.check(printable, Schema.isMaxLength(128), Schema.isPattern(/\S/));

const path = Schema.String.check(printable, Schema.isMaxLength(4096));

const relative = (value: string) =>
  !value.includes("\\") &&
  value
    .split("/")
    .every(
      (part) =>
        part !== "" && part !== "." && part !== ".." && byteLength(part) <= MAX_FILE_NAME_BYTES,
    );

const root = path.check(
  Schema.makeFilter((value) => value.startsWith("/") && relative(value.slice(1))),
);

const item = path.check(Schema.makeFilter(relative));

export const ControlItemId = item;

const nonNegative = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const selectionId = Schema.String.check(printable, Schema.isMaxLength(256), Schema.isPattern(/\S/));

const selectionIds = Schema.NonEmptyArray(selectionId).check(
  Schema.isMaxLength(256),
  Schema.isUnique(),
);

export const ControlTimeRange = Schema.Struct({
  from: nonNegative,
  until: nonNegative,
}).check(Schema.makeFilter((value) => value.until >= value.from));

export const ControlPointerRegion = FrameBox.check(insideFrame);

export type ControlPointerRegion = typeof ControlPointerRegion.Type;

export const ControlPointer = Schema.Struct({
  time: nonNegative,
  end: Schema.optionalKey(nonNegative),
  region: Schema.optionalKey(ControlPointerRegion),
  media: Schema.optionalKey(item),
}).check(Schema.makeFilter((value) => value.end === undefined || value.end >= value.time));

export type ControlPointer = typeof ControlPointer.Type;

const pointers = Schema.NonEmptyArray(ControlPointer).check(Schema.isMaxLength(16));

export const ControlSelection = Schema.Struct({
  range: Schema.optionalKey(ControlTimeRange),
  cuts: Schema.optionalKey(selectionIds),
  items: Schema.optionalKey(selectionIds),
  pointers: Schema.optionalKey(pointers),
}).check(
  Schema.makeFilter(
    (value) =>
      value.range !== undefined ||
      value.cuts !== undefined ||
      value.items !== undefined ||
      value.pointers !== undefined,
  ),
);

export type ControlSelection = typeof ControlSelection.Type;

const state = Schema.Struct({
  workspace: Schema.Struct({ root, name: Schema.String }),
  tabs: Schema.Array(item).check(Schema.isUnique()),
  focusedItem: Schema.NullOr(item),
  playhead: Schema.optionalKey(Schema.NullOr(nonNegative)),
  selection: Schema.optionalKey(Schema.NullOr(ControlSelection)),
});

const validFocusState = Schema.makeFilter(
  (value: typeof state.Type) =>
    value.focusedItem !== null ||
    ((value.playhead === undefined || value.playhead === null) &&
      (value.selection === undefined || value.selection === null)),
);

export const ControlState = state.check(validFocusState);

export type ControlState = typeof ControlState.Type;

export const ControlWorkspace = Schema.Struct({
  root,
  name: Schema.String,
  active: Schema.Boolean,
});

export type ControlWorkspace = typeof ControlWorkspace.Type;

export const ControlSwitchWorkspace = Schema.Struct({ root });

export type ControlSwitchWorkspace = typeof ControlSwitchWorkspace.Type;

const show = Schema.Struct({
  root,
  id: Schema.optionalKey(item),
  time: Schema.optionalKey(nonNegative),
  focus: Schema.optionalKey(Schema.Boolean),
});

const validTime = Schema.makeFilter(
  (value: typeof show.Type) => value.time === undefined || value.id !== undefined,
);

export const ControlShow = show.check(validTime);

export type ControlShow = typeof ControlShow.Type;

export const ControlClientInfo = Schema.Struct({ name: label, version: Schema.optionalKey(label) });

export type ControlClientInfo = typeof ControlClientInfo.Type;

export const ControlClientMeta = Schema.Struct({
  agent: Schema.optionalKey(label),
  client: Schema.optionalKey(ControlClientInfo),
});

export type ControlClientMeta = typeof ControlClientMeta.Type;

export const ControlPresenceClientInfo = Schema.Struct({ name: label, version: label });

const activity = Schema.String.check(printable, Schema.isMaxLength(120), Schema.isPattern(/\S/));

const presence = Schema.Struct({
  root,
  agent: label,
  clientInfo: ControlPresenceClientInfo,
  working: Schema.Boolean,
  activity: Schema.optionalKey(activity),
  itemId: Schema.optionalKey(item),
});

const validPresenceActivity = Schema.makeFilter(
  (value: typeof presence.Type) =>
    value.working || (value.activity === undefined && value.itemId === undefined),
);

export const ControlPresence = presence.check(validPresenceActivity);

export type ControlPresence = typeof ControlPresence.Type;

const v = Schema.Literal(1);

const Request = Schema.Union([
  Schema.Struct({ v, op: Schema.Literal("state"), ...ControlClientMeta.fields }),
  Schema.Struct({ v, op: Schema.Literal("list_workspaces"), ...ControlClientMeta.fields }),
  Schema.Struct({
    v,
    op: Schema.Literal("switch_workspace"),
    ...ControlSwitchWorkspace.fields,
    ...ControlClientMeta.fields,
  }),
  Schema.Struct({
    v,
    op: Schema.Literal("show"),
    ...show.fields,
    ...ControlClientMeta.fields,
  }).check(validTime),
  Schema.Struct({ v, op: Schema.Literal("presence"), ...presence.fields }).check(
    validPresenceActivity,
  ),
]);

export type ControlRequest = typeof Request.Type;

const Response = Schema.Union([
  Schema.Struct({ v, ok: Schema.Literal(true), state: ControlState }),
  Schema.Struct({
    v,
    ok: Schema.Literal(true),
    workspaces: Schema.Array(ControlWorkspace),
    state: Schema.optionalKey(ControlState),
  }),
  Schema.Struct({ v, ok: Schema.Literal(false), message: Schema.NonEmptyString }),
]);

export type ControlResponse = typeof Response.Type;

const strict = { onExcessProperty: "error" } as const;

export const readRequest = Schema.decodeEffect(Schema.fromJsonString(Request), strict);

export const writeRequest = Schema.encodeEffect(Schema.fromJsonString(Request), strict);

export const readResponse = Schema.decodeEffect(Schema.fromJsonString(Response), strict);

export const writeResponse = Schema.encodeEffect(Schema.fromJsonString(Response), strict);
