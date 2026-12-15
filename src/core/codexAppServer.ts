import { Option, Schema } from "effect";

import {
  NOTHING,
  type ParsedLine,
  clampDetail,
  jsonLine,
  textOf,
  toolDetail,
} from "./agentParse.ts";
import { serverRequest } from "./codexApprovals.ts";
import {
  type CodexRun,
  INITIALIZE,
  type RequestId,
  THREAD,
  TURN,
  decodeRequestId,
  objectOf,
  reply,
  threadRequest,
  turnRequest,
} from "./codexProtocol.ts";
import { shellScript } from "./shellWords.ts";

const decodeChanges = Schema.decodeUnknownOption(
  Schema.Array(Schema.Struct({ path: Schema.String })),
);

/**
 * What a run keeps between lines: its thread and turn, the error Codex gave up on, and the files
 * each of its changes touches.
 */
interface TurnState {
  threadId: string | undefined;
  turnId: string | undefined;
  error: string | undefined;
  readonly changes: Map<string, ReadonlyArray<string>>;
}

const decodeUnauthorized = Schema.decodeUnknownOption(Schema.Literal("unauthorized"));

/** A kind of failure with its details, such as `{ httpConnectionFailed: { httpStatusCode: 401 } }`. */
const decodeFailureDetails = Schema.decodeUnknownOption(
  Schema.Record(
    Schema.String,
    Schema.Struct({ httpStatusCode: Schema.optional(Schema.NullOr(Schema.Finite)) }),
  ),
);

/** Whether Codex failed for want of a working sign-in: it says so, or OpenAI answered 401. */
const unauthorized = (error: Schema.JsonObject | undefined) => {
  const info = error?.["codexErrorInfo"];

  return (
    Option.isSome(decodeUnauthorized(info)) ||
    Option.exists(decodeFailureDetails(info), (kinds) =>
      Object.values(kinds).some((details) => details.httpStatusCode === 401),
    )
  );
};

/**
 * How Codex words a sign-in that failed when its error says no more than `other`, such as
 * `workspace routing discovery unauthorized (401)` or `... Please log out and sign in again.`
 */
const SIGNED_OUT_WORDING = /\bunauthorized\b|\bsign in again\b/i;

/** A failed turn, from Codex's error object when there is one. */
const failed = (message: string, error?: Schema.JsonObject): ParsedLine => ({
  events: [],
  error: message,
  signedOut: unauthorized(error) || SIGNED_OUT_WORDING.test(message) || undefined,
  ended: true,
});

/** The `id` of the object at `key`, as threads and turns carry theirs. */
const idOf = (json: Schema.JsonObject, key: string) => {
  const object = objectOf(json, key);

  return object === undefined ? undefined : textOf(object, "id");
};

const messageOf = (json: Schema.JsonObject) => {
  const error = objectOf(json, "error");

  return error === undefined ? undefined : textOf(error, "message");
};

const isSteerId = Schema.is(Schema.String.check(Schema.isUUID(4)));

/** Codex's answer to one of the run's own requests, which moves the run on to the next. */
function response(
  id: RequestId,
  json: Schema.JsonObject,
  run: CodexRun,
  state: TurnState,
): ParsedLine {
  const error = objectOf(json, "error");

  if (isSteerId(id)) {
    const accepted =
      error === undefined &&
      state.turnId !== undefined &&
      textOf(objectOf(json, "result") ?? {}, "turnId") === state.turnId;

    return { events: [], control: { kind: "steered", id, accepted } };
  }

  if (error !== undefined) return failed(messageOf(json) ?? "Codex failed", error);
  const result = objectOf(json, "result") ?? {};

  if (id === INITIALIZE) {
    return { events: [], control: reply({ method: "initialized" }, threadRequest(run)) };
  }

  if (id === TURN) {
    state.turnId = idOf(result, "turn");
    const { threadId, turnId } = state;

    return threadId === undefined || turnId === undefined
      ? NOTHING
      : { events: [], control: { kind: "turn", threadId, turnId } };
  }

  if (id !== THREAD) return NOTHING;
  const threadId = idOf(result, "thread");

  if (threadId === undefined) return failed("Codex started no thread");
  state.threadId = threadId;

  return { events: [], sessionId: threadId, control: reply(turnRequest(run, threadId)) };
}

const tool = (name: string, detail: string | undefined): ParsedLine => ({
  events: [{ type: "tool", name, detail }],
});

const compaction = (state: "running" | "done"): ParsedLine => ({
  events: [{ type: "compaction", state }],
});

/** An item of the turn as it starts: what Codex goes to do. */
function itemStarted(item: Schema.JsonObject, state: TurnState, root: string | undefined) {
  switch (textOf(item, "type")) {
    case "commandExecution": {
      const command = textOf(item, "command");

      return tool(
        "shell",
        command === undefined ? undefined : clampDetail(shellScript(command), root),
      );
    }

    case "fileChange": {
      const paths = Option.getOrElse(decodeChanges(item["changes"]), () => []).map((c) => c.path);
      const itemId = textOf(item, "id");

      if (itemId !== undefined) state.changes.set(itemId, paths);

      return tool("edit", paths.length === 0 ? undefined : clampDetail(paths, root));
    }

    case "mcpToolCall":
    case "dynamicToolCall":
      return tool(
        textOf(item, "tool") ?? "tool",
        Option.getOrUndefined(toolDetail(objectOf(item, "arguments") ?? {}, root)),
      );

    case "contextCompaction":
      return compaction("running");

    default:
      return NOTHING;
  }
}

/** An item of the turn as it ends: what Codex said, searched, or compacted. */
function itemCompleted(item: Schema.JsonObject, root: string | undefined): ParsedLine {
  switch (textOf(item, "type")) {
    case "agentMessage": {
      const text = textOf(item, "text") ?? "";

      return text.trim() === "" ? NOTHING : { events: [{ type: "text", text }], reply: text };
    }

    case "webSearch": {
      const query = textOf(item, "query");

      return tool(
        "WebSearch",
        query === undefined || query === "" ? undefined : clampDetail(query, root),
      );
    }

    case "contextCompaction":
      return compaction("done");

    default:
      return NOTHING;
  }
}

/**
 * The turn's end; anything but a completed turn is its failure, with the error the turn gives or
 * else the last one Codex gave up on.
 */
function turnCompleted(turn: Schema.JsonObject, state: TurnState): ParsedLine {
  if (textOf(turn, "status") === "completed") return { events: [], ended: true };

  return failed(messageOf(turn) ?? state.error ?? "Codex failed", objectOf(turn, "error"));
}

/** Whether `turnId` is the run's own turn, or may be, while Codex hasn't said which that is. */
const ownTurn = (turnId: string | undefined, state: TurnState) =>
  state.turnId === undefined || turnId === state.turnId;

/**
 * A notification about the run's own thread. Subagents work in threads of their own, which tell
 * the run nothing about its turn, though what they ask still goes to the board.
 */
function notification(
  method: string,
  params: Schema.JsonObject,
  state: TurnState,
  root: string | undefined,
): ParsedLine {
  if (method === "serverRequest/resolved") {
    return Option.match(decodeRequestId(params["requestId"]), {
      onNone: () => NOTHING,
      onSome: (id) => ({ events: [], control: { kind: "cancel", id: String(id) } }),
    });
  }

  if (state.threadId === undefined || textOf(params, "threadId") !== state.threadId) return NOTHING;
  const item = objectOf(params, "item");

  switch (method) {
    case "item/started":
      return item === undefined ? NOTHING : itemStarted(item, state, root);
    case "item/completed":
      return item === undefined ? NOTHING : itemCompleted(item, root);
    case "turn/completed": {
      const turn = objectOf(params, "turn") ?? {};

      return ownTurn(textOf(turn, "id"), state) ? turnCompleted(turn, state) : NOTHING;
    }

    // An error Codex won't try again fails the turn, which still ends with `turn/completed`, as
    // `codex exec` waits for it.
    case "error":
      if (params["willRetry"] !== true && ownTurn(textOf(params, "turnId"), state)) {
        state.error = messageOf(params) ?? state.error;
      }

      return NOTHING;

    default:
      return NOTHING;
  }
}

/**
 * The reader for one turn of `codex app-server`: each line Codex writes, with what the run sends
 * back, so the connection opens, the thread starts or resumes, and the turn runs. Paths under
 * `root`, the workspace the run is in, show relative to it.
 */
export function codexTurn(run: CodexRun): (line: string, root: string | undefined) => ParsedLine {
  const state: TurnState = {
    threadId: undefined,
    turnId: undefined,
    error: undefined,
    changes: new Map(),
  };

  return (text, root) => {
    const json = jsonLine(text);

    if (Option.isNone(json)) return NOTHING;
    const message = json.value;
    const method = textOf(message, "method");
    const id = Option.getOrUndefined(decodeRequestId(message["id"]));
    const params = objectOf(message, "params") ?? {};

    if (method === undefined) return id === undefined ? NOTHING : response(id, message, run, state);

    if (id === undefined) return notification(method, params, state, root);

    return { events: [], control: serverRequest(id, method, params, state.changes, root) };
  };
}
