import { Option, Struct } from "effect";
import { toast } from "sonner";

import { sendSlashFeedback } from "@/components/feedback-dialog";

import { planningOnly } from "../../../../src/core/creative.ts";
import {
  api,
  type AgentChoice,
  type Delivery,
  type EditInput,
  type EditReceipt,
  type ItemDetail,
  type ItemPointer,
  type Media,
  type ModelSettings,
} from "../../api.ts";
import { currentLocale } from "../../i18n/index.ts";
import type { PrepareFootage } from "../../lib/clip-edit.ts";
import { copyPrompt } from "../../lib/clipboard.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import { feedbackCommand } from "../../lib/feedback.ts";
import { errorText } from "../../lib/notify.ts";
import { pointerTokens, requestPointers } from "../../lib/pointer-draft.ts";
import { FRAME_WAIT_MS, frameToken, pinFrames, releaseFrame } from "../../lib/pointer-frames.ts";
import { requestKeys } from "../../lib/pointer-handoff.ts";
import { requestNumber } from "../../lib/requests.ts";
import { sendingRun, sentRun, settledRun, type OnRun } from "../../lib/run.ts";
import { cutRef, type Target } from "../../lib/target.ts";
import { releaseRequestKey, requestFingerprint, requestKeyFor } from "./canvas-data.ts";

/**
 * The request as the server takes it, with only the parts of the target that are set. One that
 * points at other videos waits for the item's run rather than steering it.
 */
export function editInput(
  body: string,
  agent: AgentChoice,
  settings: ModelSettings,
  media: Media | undefined,
  target: Target,
  versions = 1,
  attachments: ReadonlyArray<string> = [],
  delivery: Delivery = "steer",
  revision?: string,
  pointers: ReadonlyArray<ItemPointer> = [],
) {
  const input: EditInput = {
    body,
    agent,
    delivery: pointers.length > 0 ? "queue" : delivery,
    ...settings,
  };

  if (revision) input.revision = revision;

  if (versions > 1) input.variants = versions;

  if (attachments.length > 0) input.attachments = [...attachments];

  if (pointers.length > 0) input.pointers = [...pointers];

  if (media !== undefined) input.media = media.name;

  if (target.start !== undefined) input.timecode = target.start;

  if (target.end !== undefined) input.end = target.end;

  if (target.region !== undefined) input.region = target.region;

  const shot = cutRef(target);

  if (Option.isSome(shot)) input.shot = shot.value;

  return input;
}

/**
 * Where a request went: onto the item as an edit, or to the Cutfac team as `/feedback`, which
 * leaves the item, and what was picked on it, as they were. A `/feedback` closed unsent is kept,
 * still in the box.
 */
export type SentTo = "item" | "team" | "kept";

export function requestAttempt(itemId: string, input: EditInput) {
  const fingerprint = requestFingerprint(itemId, input);
  const requestKey = requestKeyFor(requestKeys, fingerprint, () => crypto.randomUUID());

  return { fingerprint, requestKey };
}

/**
 * Ask for an edit, or pass a `/feedback` message on to the Cutfac team. The item comes back with
 * the request on it, sent or lined up behind the item's run; when it went to no agent, its prompt
 * is copied to paste into one.
 */
export async function sendRequest(
  item: ItemDetail,
  input: EditInput,
  onItem: (item: ItemDetail, feedbackId: string) => void,
  onRun: OnRun,
  prepare?: PrepareFootage,
): Promise<SentTo> {
  const feedback = feedbackCommand(input.body);

  // `/feedback` is for the people who make Cutfac, so it never reaches the agent or the item.
  if (Option.isSome(feedback)) {
    return (await sendSlashFeedback(feedback.value, input.agent)) ? "team" : "kept";
  }

  const unpin = pinFrames(input.pointers ?? []);

  try {
    onRun((run) => sendingRun(run, item, input));
    const selected = input.timecode !== undefined || input.region !== undefined;
    const prepared = prepare && selected ? await prepare() : undefined;
    const ready: EditInput = prepared ? { ...input, ...prepared } : input;

    const receipt = await postRequest(item, ready);
    onItem(receipt.item, receipt.feedbackId);
    onRun((run) => sentRun(run, receipt, ready));

    return "item";
  } catch (cause) {
    onRun(settledRun);
    throw cause;
  } finally {
    unpin();
  }
}

function withFirstCreative(input: EditInput, first: EditorSession["firstDraft"]): EditInput {
  if (!first?.creative || first.message !== input.body || input.shot !== undefined) return input;
  const { creative } = first;

  if (!planningOnly(creative)) return { ...input, creative };

  if (
    input.timecode !== undefined ||
    input.end !== undefined ||
    input.region !== undefined ||
    input.revision !== undefined ||
    (input.variants ?? 1) > 1
  )
    return input;

  return { ...Struct.omit(input, ["media"]), creative };
}

/**
 * Send a chat request with the videos attached in the session's draft. Once the request is on
 * the item those attachments leave the draft, wherever it is by then; one attached again while
 * the request was on its way stays.
 */
export async function sendWithDraftPointers(
  session: EditorSession,
  item: ItemDetail,
  request: (pointers: ReadonlyArray<ItemPointer>) => EditInput,
  onItem: (item: ItemDetail, feedbackId: string) => void,
  onRun: OnRun,
  prepare?: PrepareFootage,
): Promise<SentTo> {
  const taken = session.get("pointers");
  const sent = { id: item.id, created: item.doc.created, pointerTokens: pointerTokens(taken) };
  const input = request(requestPointers(taken));

  const ready = withFirstCreative(input, session.firstDraft);
  const sentTo = await sendRequest(item, ready, onItem, onRun, prepare);

  if (sentTo !== "kept") session.clearFirstDraft();

  if (sentTo === "item" && taken.length > 0) session.acknowledge(sent);

  return sentTo;
}

/** `pointers` with each part's frame, for the parts whose frame is staged in time. */
function withFrames(pointers: ReadonlyArray<ItemPointer>): Promise<ItemPointer[]> {
  return Promise.all(
    pointers.map(async (pointer) => {
      const { part } = pointer;

      if (part === undefined || part.frame !== undefined) return pointer;

      return Option.match(await frameToken(part.key, FRAME_WAIT_MS), {
        onNone: () => pointer,
        onSome: (frame) => ({ ...pointer, part: { ...part, frame } }),
      });
    }),
  );
}

/**
 * Put the request on the item for the agent, saying what it warned of; when it went to no agent,
 * its prompt is fetched and copied to paste into one, without holding up the send.
 */
export async function postRequest(
  item: ItemDetail,
  input: EditInput,
  { fingerprint, requestKey } = requestAttempt(item.id, input),
): Promise<EditReceipt> {
  const { pointers } = input;

  const receipt = await api.requestEdit(item.id, {
    ...input,
    requestKey,
    ...(pointers !== undefined && { pointers: await withFrames(pointers) }),
    locale: currentLocale(),
  });

  releaseRequestKey(requestKeys, fingerprint);

  for (const pointer of pointers ?? []) if (pointer.part) releaseFrame(pointer.part.key);

  for (const warning of receipt.warnings) toast.warning(warning);

  if (receipt.sent === "queue") {
    copyPrompt(
      requestNumber(receipt.item, receipt.feedbackId),
      api.editPrompt(item.id, receipt.feedbackId).then(({ prompt }) => prompt),
      (cause) => toast.error(errorText(cause)),
    );
  }

  return receipt;
}
