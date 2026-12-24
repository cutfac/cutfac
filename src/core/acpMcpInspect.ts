import { Option, Predicate, Schema } from "effect";

import { type McpTargetResult, inspectMcpTarget } from "./acpSchema.ts";
import {
  decodeArgument,
  inspectDispatcherCommand,
  isNonBlankParts,
  safeAddress,
  safeDispatcherLocation,
} from "./acpToolDetail.ts";
import { decodeList, decodeObject } from "./agentParse.ts";
import { type ApprovalNotice } from "./approval.ts";

export interface McpCallInspection {
  readonly target: McpTargetResult;
  readonly args: "empty" | "supplied" | "conflicting" | "invalid";
  readonly commands: ReadonlyArray<string>;
  readonly addresses: ReadonlyArray<string>;
  readonly hasCommandField: boolean;
  readonly hasAddressField: boolean;
  readonly hasUnrecognized: boolean;
}

export interface McpPermissionInspection {
  readonly inspection: McpCallInspection;
  readonly paths: ReadonlyArray<string>;
}

const ARGS_KEYS = ["Arguments", "arguments"] as const;

const OPAQUE_COMMAND_KEYS = ["argv", "shell", "script"] as const;

const ADDRESS_KEYS = ["url", "urls", "uri", "endpoint", "href", "host", "hostname"] as const;

const META_COMMAND_KEYS = new Set(["command", "args", "cmd", "argv", "shell", "script"]);

const META_ADDRESS_KEYS = new Set<string>(ADDRESS_KEYS);

const STANDARD_TOOL_CALL_KEYS = new Set([
  "toolCallId",
  "name",
  "title",
  "kind",
  "rawInput",
  "locations",
  "status",
  "content",
  "rawOutput",
  "_meta",
]);

const HARMLESS_TOOL_CALL_STATUSES = new Set(["pending", "in_progress", "completed", "failed"]);

const STANDARD_PARAMS_KEYS = new Set(["sessionId", "toolCall", "options", "_meta"]);

const toList = (value: string | ReadonlyArray<string>): ReadonlyArray<string> =>
  Predicate.isString(value) ? [value] : value;

const argumentList = (value: Schema.Json | undefined): ReadonlyArray<string> =>
  Option.match(decodeArgument(value), { onNone: () => [], onSome: toList });

function classifyArgs(value: Schema.Json | undefined): "empty" | "supplied" | "invalid" {
  if (value === undefined || value === null) return "empty";
  const obj = decodeObject(value);

  return Option.isSome(obj)
    ? Object.keys(obj.value).length === 0
      ? "empty"
      : "supplied"
    : "invalid";
}

interface InspectionState {
  readonly commands: string[];
  readonly addresses: string[];
  hasCommandField: boolean;
  hasAddressField: boolean;
  hasUnrecognized: boolean;
}

const createState = (base?: McpCallInspection): InspectionState => ({
  commands: base === undefined ? [] : [...base.commands],
  addresses: base === undefined ? [] : [...base.addresses],
  hasCommandField: base?.hasCommandField ?? false,
  hasAddressField: base?.hasAddressField ?? false,
  hasUnrecognized: base?.hasUnrecognized ?? false,
});

const emptyInspection = (hasUnrecognized: boolean): McpCallInspection => ({
  target: { status: "missing" },
  args: "empty",
  ...createState(),
  hasUnrecognized,
});

function recordCommand(
  commandParts: ReadonlyArray<string>,
  argParts: ReadonlyArray<string>,
  state: InspectionState,
  hideCommand = false,
): void {
  const result = inspectDispatcherCommand(commandParts, argParts);

  if (!hideCommand && Option.isSome(result.command)) state.commands.push(result.command.value);
  state.addresses.push(...result.addresses);
  state.hasAddressField = state.hasAddressField || result.hasAddress;
  state.hasUnrecognized = state.hasUnrecognized || result.hidden || hideCommand;
}

function markOpaqueKey(key: string, state: InspectionState): void {
  state.hasCommandField = state.hasCommandField || META_COMMAND_KEYS.has(key);
  state.hasAddressField = state.hasAddressField || META_ADDRESS_KEYS.has(key);
}

function inspectCommandAndAddressFields(
  obj: Schema.JsonObject,
  consumed: Set<string>,
  state: InspectionState,
): void {
  if (Object.hasOwn(obj, "command")) {
    consumed.add("command");
    state.hasCommandField = true;
    const hasArgs = Object.hasOwn(obj, "args");

    if (hasArgs) consumed.add("args");

    const commandParts = argumentList(obj["command"]);

    if (isNonBlankParts(commandParts)) {
      const argsValue = hasArgs ? obj["args"] : undefined;

      if (argsValue !== undefined && argsValue !== null) {
        const decodedArgs = decodeArgument(argsValue);

        if (Option.isSome(decodedArgs))
          recordCommand(commandParts, toList(decodedArgs.value), state);
        else recordCommand(commandParts, [], state, true);
      } else {
        recordCommand(commandParts, [], state);
      }
    } else {
      state.hasUnrecognized = true;
    }
  }

  if (Object.hasOwn(obj, "cmd")) {
    consumed.add("cmd");
    state.hasCommandField = true;
    const cmdParts = argumentList(obj["cmd"]);

    if (isNonBlankParts(cmdParts)) recordCommand(cmdParts, [], state);
    else state.hasUnrecognized = true;
  }

  for (const key of OPAQUE_COMMAND_KEYS) {
    if (!Object.hasOwn(obj, key)) continue;
    consumed.add(key);
    state.hasCommandField = true;
    state.hasUnrecognized = true;
  }

  for (const key of ADDRESS_KEYS) {
    if (!Object.hasOwn(obj, key)) continue;
    consumed.add(key);
    state.hasAddressField = true;
    const items = argumentList(obj[key]);

    if (items.length === 0) {
      state.hasUnrecognized = true;
      continue;
    }

    for (const item of items) {
      const address = safeAddress(item);

      if (Option.isSome(address)) state.addresses.push(address.value);
      else state.hasUnrecognized = true;
    }
  }
}

function inspectOpaqueMeta(value: Schema.Json | undefined, state: InspectionState): void {
  if (value === undefined || value === null) return;
  const meta = decodeObject(value);
  const keys = Option.isSome(meta) ? Object.keys(meta.value) : undefined;

  if (keys === undefined || keys.length > 0) state.hasUnrecognized = true;

  for (const key of keys ?? []) markOpaqueKey(key, state);
}

export function inspectMcpInput(rawInput: Schema.Json | undefined): McpCallInspection {
  if (rawInput === undefined || rawInput === null) return emptyInspection(false);
  const decodedRaw = decodeObject(rawInput);

  if (Option.isNone(decodedRaw)) return emptyInspection(true);

  const raw = decodedRaw.value;
  const target = inspectMcpTarget(raw);
  const consumed = new Set<string>(target.status === "missing" ? [] : target.keys);
  const state = createState();
  const argKeys = ARGS_KEYS.filter((key) => Object.hasOwn(raw, key));

  for (const key of argKeys) consumed.add(key);

  let args: McpCallInspection["args"] = "empty";

  if (argKeys.length === 1 && argKeys[0] !== undefined) {
    args = classifyArgs(raw[argKeys[0]]);
  } else if (argKeys.length > 1) {
    args = "conflicting";

    if (argKeys.some((key) => classifyArgs(raw[key]) === "invalid")) state.hasUnrecognized = true;
  }

  inspectCommandAndAddressFields(raw, consumed, state);

  if (Object.keys(raw).some((key) => !consumed.has(key))) state.hasUnrecognized = true;

  return { target, args, ...state };
}

const isNonEmpty = <T>(
  value: Schema.Json | undefined,
  decode: (input: Schema.Json) => Option.Option<T>,
  empty: (decoded: T) => boolean,
) => value !== undefined && value !== null && !Option.exists(decode(value), empty);

export function inspectMcpPermission(
  params: Schema.JsonObject,
  rawInput: Schema.Json | undefined,
  locations: readonly string[],
  root: string | undefined,
  authoritative: boolean,
): McpPermissionInspection {
  const base = inspectMcpInput(rawInput);
  const target: McpTargetResult = authoritative ? base.target : { status: "missing" };
  let args = base.args;
  const state = createState(base);
  const safePaths: string[] = [];

  for (const path of locations) {
    const loc = safeDispatcherLocation(path, root);

    if (loc.kind === "address") {
      state.addresses.push(loc.value);
      state.hasAddressField = true;
    } else if (loc.kind === "path") {
      safePaths.push(loc.value);
    } else if (loc.kind === "unsafe") {
      state.hasUnrecognized = true;
    }
  }

  const rawToolCall = decodeObject(params["toolCall"]);

  if (Option.isSome(rawToolCall)) {
    const tc = rawToolCall.value;
    const consumed = new Set<string>(STANDARD_TOOL_CALL_KEYS);
    const status = tc["status"];

    if (
      status !== undefined &&
      status !== null &&
      !(Predicate.isString(status) && HARMLESS_TOOL_CALL_STATUSES.has(status))
    )
      state.hasUnrecognized = true;

    if (
      isNonEmpty(tc["content"], decodeList, (list) => list.length === 0) ||
      isNonEmpty(tc["rawOutput"], decodeObject, (obj) => Object.keys(obj).length === 0)
    )
      state.hasUnrecognized = true;

    inspectOpaqueMeta(tc["_meta"], state);
    inspectCommandAndAddressFields(tc, consumed, state);

    const tcArgKeys = ARGS_KEYS.filter((key) => Object.hasOwn(tc, key));

    if (tcArgKeys.length > 0) {
      for (const key of tcArgKeys) consumed.add(key);
      state.hasUnrecognized = true;

      const hasRawInputArgs = Option.exists(decodeObject(rawInput), (obj) =>
        ARGS_KEYS.some((key) => Object.hasOwn(obj, key)),
      );

      const statuses = tcArgKeys.map((key) => classifyArgs(tc[key]));

      if (statuses.some((item) => item !== "empty"))
        args = hasRawInputArgs || tcArgKeys.length > 1 ? "conflicting" : (statuses[0] ?? "invalid");
    }

    if (Object.keys(tc).some((key) => !consumed.has(key))) state.hasUnrecognized = true;
  }

  inspectOpaqueMeta(params["_meta"], state);

  for (const key of Object.keys(params)) {
    if (STANDARD_PARAMS_KEYS.has(key)) continue;
    state.hasUnrecognized = true;
    markOpaqueKey(key, state);
  }

  return { inspection: { target, args, ...state }, paths: safePaths };
}

const commandShowsAddress = (command: string, address: string) =>
  command.split(/\s+/).some((token) => token === address || token === `${address}/`);

export function mcpEvidenceLines(inspection: McpCallInspection): ReadonlyArray<string> {
  return [
    ...inspection.commands,
    ...inspection.addresses.filter(
      (address) => !inspection.commands.some((command) => commandShowsAddress(command, address)),
    ),
  ];
}

export function mcpNotices(inspection: McpCallInspection): ReadonlyArray<ApprovalNotice> {
  const { target, args, hasCommandField, hasAddressField, hasUnrecognized } = inspection;

  const entries: ReadonlyArray<readonly [boolean, ApprovalNotice]> = [
    [hasCommandField, "mcp-command"],
    [hasAddressField, "mcp-address"],
    [target.status === "missing", "mcp-unverified"],
    [
      (target.status !== "valid" && target.status !== "missing") || args === "conflicting",
      "mcp-conflicting",
    ],
    [hasUnrecognized || args === "invalid", "mcp-unrecognized"],
    [args === "supplied", "mcp-supplied-args"],
    [
      target.status === "valid" &&
        args === "empty" &&
        !hasCommandField &&
        !hasAddressField &&
        !hasUnrecognized,
      "mcp-empty-args",
    ],
  ];

  return entries.flatMap(([active, notice]) => (active ? [notice] : []));
}
