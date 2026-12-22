import { Option } from "effect";

import type { Composition } from "../../../src/core/composition.ts";
import { suggestedPrompt } from "../../../src/core/editReply.ts";
import type { Feedback, HistoryDoc, ItemDetail, Variant } from "../api.ts";
import { replyBlocks } from "./replyBlocks.ts";
import { liveFor, runView, type LiveRun, type RunView } from "./run.ts";
import { targetOf } from "./target.ts";

/** The item's requests in the order they were made, which is how the chat numbers them. */
export const inOrder = (item: Pick<ItemDetail, "doc">) =>
  item.doc.feedback.toSorted((a, b) => a.at.localeCompare(b.at));

/** A request's number in the chat, counting from 1 in the order they were made. */
export function requestNumber(item: Pick<ItemDetail, "doc">, id: string): number | undefined {
  const index = inOrder(item).findIndex((feedback) => feedback.id === id);

  return index < 0 ? undefined : index + 1;
}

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

/** What a result check reads: the media list, and the item's history when it is a full detail. */
type ResultItem = Pick<ItemDetail, "media"> & Partial<Pick<ItemDetail, "history">>;

/**
 * The media changed since the request's run began, or versions of it were saved: the agent wrote a
 * result that waits for a decision. A request that waited counts from when its turn came, not from
 * when it was made.
 */
export function hasResult(item: ResultItem, feedback: Feedback, running: boolean): boolean {
  const context = feedback.context;

  if (running || feedback.decision !== undefined) return false;

  if (versionsOf(feedback).length > 0) return true;

  if (context?.after !== undefined || context?.afterRevision !== undefined) return true;

  // A request on an editable film is judged by its revisions, not by its output MP4's mtime:
  // exporting the film rewrites that file without changing the film. Only an edit the history
  // records for this request is its result; the person's own edits and exports are not.
  if (context?.revision !== undefined || context?.beforeRevision !== undefined) {
    const start = context.beforeRevision ?? context.revision;

    return (
      item.history?.versions.some(
        (version) =>
          version.feedbackId === feedback.id &&
          version.media === feedback.media &&
          version.cause === "edit" &&
          version.revision !== undefined &&
          version.revision !== start,
      ) ?? false
    );
  }

  if (context?.before === undefined) return false;

  const current = item.media.find((media) => media.name === feedback.media);
  const finished = feedback.run?.finishedAt ?? feedback.resolvedAt;

  return (
    current !== undefined &&
    current.mtime > Date.parse(feedback.baseline ?? feedback.at) &&
    (finished === undefined || current.mtime <= Date.parse(finished))
  );
}

/**
 * What a request card says about the clip and frame made for the agent: whether an open request
 * still waits on them, and the first reference file that could not be made.
 */
export interface MaterialState {
  readonly preparing: boolean;
  readonly warning: string | undefined;
}

export function materialState(feedback: Feedback, open: boolean): MaterialState {
  const context = feedback.context;

  return {
    preparing: open && context?.preparing === true,
    warning: context?.warnings?.[0],
  };
}

/** A caption can contain a question mark, even at the end of a finished answer. */
const closingQuestion = (reply: string, suggestion: Option.Option<string>) =>
  replyBlocks(reply).question !== undefined ||
  (Option.isNone(suggestion) && /[?？؟][*_]*\s*$/u.test(reply));

export const asksUser = (
  item: ResultItem,
  feedback: Feedback,
  run: Pick<RunView, "status" | "running" | "reply" | "suggestion">,
) =>
  feedback.status === "open" &&
  feedback.decision === undefined &&
  !run.running &&
  Option.contains(run.status, "done") &&
  (Option.isNone(run.reply) || closingQuestion(run.reply.value, run.suggestion)) &&
  !hasResult(item, feedback, false);

export interface PromptSuggestion {
  readonly id: string;
  readonly text: string;
}

export interface ChatPrompt {
  readonly answering: boolean;
  readonly suggestion: Option.Option<PromptSuggestion>;
}

const suggest = (id: string, value: string) =>
  Option.map(suggestedPrompt(value), (text) => ({ id, text }));

// A retry stays in its original place in the chat.
const turnAt = (entry: Feedback) => entry.run?.startedAt ?? entry.at;

/** Only the question being answered or the most recent reply can fill the empty composer. */
export function chatPrompt(
  item: ItemDetail,
  run: LiveRun,
  steering: boolean,
  media: string | undefined,
  recommend: string,
): ChatPrompt {
  const none = Option.none<PromptSuggestion>();

  if (item.running || run.status === "running") {
    const ask = run.approvals.find((approval) => approval.kind === "question");
    const questions = ask?.questions ?? [];
    const [question] = questions;

    if (!steering || !ask || questions.some((entry) => entry.secret))
      return { answering: false, suggestion: none };

    const single =
      run.approvals.length === 1 && questions.length === 1 && question && !question.multiple;

    return {
      answering: true,
      suggestion: single
        ? suggest(`${run.subject}:${ask.id}`, question.options[0]?.label ?? recommend)
        : none,
    };
  }

  const requests = item.doc.feedback.toSorted(
    (a, b) => turnAt(a).localeCompare(turnAt(b)) || a.at.localeCompare(b.at),
  );

  const last = requests.at(-1);

  const asked = requests.findLast((feedback) =>
    asksUser(item, feedback, runView(feedback.run, liveFor(run, feedback), false)),
  );

  const answering = asked !== undefined;

  if (
    !last ||
    run.sending ||
    (run.subject !== undefined && run.subject !== last.id) ||
    requests.some(isWaiting) ||
    (answering && asked !== last) ||
    (last.media !== undefined && last.media !== media) ||
    last.decision === "restored" ||
    versionsOf(last).length > 0
  )
    return { answering, suggestion: none };

  const source = run.subject === last.id ? run : last.run;

  if (source?.status !== "done" || !source.reply) return { answering, suggestion: none };

  const text = answering
    ? (replyBlocks(source.reply).question?.answers[0] ?? recommend)
    : source.suggestion;

  return { answering, suggestion: text === undefined ? none : suggest(last.id, text) };
}

/**
 * How the chat offers to run an open request: to send it, when nothing ran it yet; to run it
 * again, after a run that failed or was stopped, or after a production run that finished without
 * a result or a question (to finish, when its film is already saved); or not at all while it runs,
 * after any other finished run, or once its result came in, which the user's own agent can bring.
 * No retry or finish is offered while another run is live, a request waits, or a send is on its
 * way.
 */
export function runOffer(
  feedback: Pick<Feedback, "id" | "status" | "decision" | "creative">,
  run: Pick<RunView, "status" | "running">,
  result: boolean,
  asks: boolean,
  history: Pick<HistoryDoc, "versions">,
  busy: boolean,
): Option.Option<"send" | "retry" | "finish"> {
  const open = feedback.status === "open" && feedback.decision === undefined;

  if (!open || result || run.running) return Option.none();

  if (Option.contains(run.status, "done")) {
    if (feedback.creative?.kind !== "produce" || asks || busy) return Option.none();

    const saved = history.versions.some(
      (version) =>
        version.feedbackId === feedback.id &&
        (version.cause === "edit" || version.cause === "original"),
    );

    return Option.some(saved ? "finish" : "retry");
  }

  if (Option.isNone(run.status)) return Option.some("send");

  return busy ? Option.none() : Option.some("retry");
}

/** Where a request still in play stands, as its pin on the frame shows it. */
export type PinState = "working" | "waiting" | "halted" | "review";

/** A request still in play, numbered as the chat numbers it. */
export interface Pin {
  readonly feedback: Feedback;
  readonly number: number;
  readonly state: PinState;
}

export function pinState(
  item: ItemDetail,
  feedback: Feedback,
  live: LiveRun,
): Option.Option<PinState> {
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
export function pinsOn(
  item: ItemDetail,
  media: string | undefined,
  live: LiveRun,
  film?: Composition,
): Pin[] {
  return inOrder(item).flatMap((feedback, index) => {
    const state = feedback.media === media ? pinState(item, feedback, live) : Option.none();

    if (Option.isNone(state)) return [];
    const target = targetOf(feedback, film);

    if (target.lost) return [];

    return [
      {
        feedback:
          film && feedback.context?.anchor
            ? { ...feedback, timecode: target.start, end: target.end, region: target.region }
            : feedback,
        number: index + 1,
        state: state.value,
      },
    ];
  });
}
