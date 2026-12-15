import { Option } from "effect";

import type { Feedback, ItemDetail, Variant } from "../api.ts";
import { replyBlocks } from "./replyBlocks.ts";
import { liveFor, runView, type LiveRun, type RunView } from "./run.ts";

/** The item's requests in the order they were made, which is how the chat numbers them. */
export const inOrder = (item: ItemDetail) =>
  item.doc.feedback.toSorted((a, b) => a.at.localeCompare(b.at));

export const isWaiting = (feedback: Feedback) =>
  feedback.waiting !== undefined && feedback.status === "open";

/** The requests lined up for the board's agent, in the order they will run. */
export const waitingLine = (requests: ReadonlyArray<Feedback>) => requests.filter(isWaiting);

/**
 * Requests wait and nothing runs: the run before them failed, was stopped, or was cut off. Right
 * after a run finishes its work the next one is about to start, so the line is moving, not held.
 */
export function linePaused(item: ItemDetail, live: LiveRun): boolean {
  if (item.running || live.status === "running" || !item.doc.feedback.some(isWaiting)) return false;

  return live.subject === undefined || live.status !== "done";
}

/** The most versions one request can ask for; the server holds the same limit. */
export const MAX_VARIANTS = 4;

/** The versions the agent saved for the user to pick from, until one is kept or none. */
export const versionsOf = (feedback: Feedback): ReadonlyArray<Variant> =>
  feedback.decision === undefined ? (feedback.variants?.saved ?? []) : [];

/** Every version the agent saved, kept from or not, until they are dropped. */
export const savedVersions = (feedback: Feedback): ReadonlyArray<Variant> =>
  feedback.variants?.saved ?? [];

/** What the media shows of a request with versions, when it is the original rather than one. */
export const ORIGINAL = "original";

/** Which of a request's versions the media shows: `ORIGINAL`, a version's id, or none picked yet. */
export function versionInUse(feedback: Feedback): Option.Option<string> {
  if (feedback.decision === "restored") return Option.some(ORIGINAL);

  if (feedback.decision !== "approved") return Option.none();

  const { picked } = feedback.variants ?? {};

  return Option.fromUndefinedOr(savedVersions(feedback).find((v) => v.label === picked)?.id);
}

/** The media a request's versions are of. */
export const versionsMedia = (feedback: Feedback) =>
  Option.fromUndefinedOr(feedback.variants?.media ?? feedback.media);

/**
 * The media changed since the request's run began, or versions of it were saved: the agent wrote a
 * result that waits for a decision. A request that waited counts from when its turn came, not from
 * when it was made.
 */
export function hasResult(
  item: Pick<ItemDetail, "media">,
  feedback: Feedback,
  running: boolean,
): boolean {
  const context = feedback.context;

  if (running || feedback.decision !== undefined) return false;

  if (versionsOf(feedback).length > 0) return true;

  if (context?.before === undefined) return false;

  if (context.after !== undefined) return true;

  const current = item.media.find((media) => media.name === feedback.media);
  const finished = feedback.run?.finishedAt ?? feedback.resolvedAt;

  return (
    current !== undefined &&
    current.mtime > Date.parse(feedback.baseline ?? feedback.at) &&
    (finished === undefined || current.mtime <= Date.parse(finished))
  );
}

/** An open request alone can't tell a closing question from a text-only summary. */
const closingQuestion = (reply: string) =>
  /[?？؟](?:\s|$|[*_])/u.test(reply) || replyBlocks(reply).question !== undefined;

export const asksUser = (
  item: Pick<ItemDetail, "media">,
  feedback: Feedback,
  run: Pick<RunView, "status" | "running" | "reply">,
) =>
  feedback.status === "open" &&
  feedback.decision === undefined &&
  !run.running &&
  Option.contains(run.status, "done") &&
  (Option.isNone(run.reply) || closingQuestion(run.reply.value)) &&
  !hasResult(item, feedback, false);

/**
 * How the chat offers to run an open request: to send it, when nothing ran it yet; to run it
 * again, after a run that failed or was stopped; or not at all, while it runs, after a run that
 * finished, or once its result came in, which the user's own agent can also bring.
 */
export function runOffer(
  open: boolean,
  run: Pick<RunView, "status" | "running">,
  result: boolean,
): Option.Option<"send" | "retry"> {
  if (!open || result || run.running || Option.contains(run.status, "done")) return Option.none();

  return Option.some(Option.isNone(run.status) ? "send" : "retry");
}

/** Where a request still in play stands, as its pin on the frame shows it. */
export type PinState = "working" | "waiting" | "halted" | "review";

/** A request still in play, numbered as the chat numbers it. */
export interface Pin {
  readonly feedback: Feedback;
  readonly number: number;
  readonly state: PinState;
}

function pinState(item: ItemDetail, feedback: Feedback, live: LiveRun): Option.Option<PinState> {
  const run = runView(feedback.run, liveFor(live, feedback), item.running);

  if (run.running) return Option.some("working");

  if (isWaiting(feedback)) return Option.some("waiting");

  if (hasResult(item, feedback, false)) return Option.some("review");

  const open = feedback.status === "open" && feedback.decision === undefined;

  return open && Option.exists(run.status, (status) => status === "failed" || status === "stopped")
    ? Option.some("halted")
    : Option.none();
}

/** The requests on `media` still in play: working, waiting, halted, or waiting for a decision. */
export function pinsOn(item: ItemDetail, media: string | undefined, live: LiveRun): Pin[] {
  return inOrder(item).flatMap((feedback, index) => {
    const state = feedback.media === media ? pinState(item, feedback, live) : Option.none();

    return Option.toArray(
      Option.map(state, (pin) => ({ feedback, number: index + 1, state: pin })),
    );
  });
}
