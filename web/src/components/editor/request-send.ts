import { Option } from "effect";
import { toast } from "sonner";

import { sendSlashFeedback } from "@/components/feedback-dialog";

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

const requestKeys = new Map<string, string>();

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

  const fingerprint = requestFingerprint(item.id, input);
  const requestKey = requestKeyFor(requestKeys, fingerprint, () => crypto.randomUUID());

  onRun((run) => sendingRun(run, item, { ...input, requestKey }));

  try {
    const selected = input.timecode !== undefined || input.region !== undefined;
    const prepared = prepare && selected ? await prepare() : undefined;

    const request: EditInput = prepared
      ? { ...input, ...prepared, requestKey }
      : { ...input, requestKey };

    const receipt = await postRequest(item, request);
    releaseRequestKey(requestKeys, fingerprint);
    onItem(receipt.item, receipt.feedbackId);
    onRun((run) => sentRun(run, receipt, request));

    return "item";
  } catch (cause) {
    onRun(settledRun);
    throw cause;
  }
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
  const sentTo = await sendRequest(item, request(requestPointers(taken)), onItem, onRun, prepare);

  if (sentTo === "item" && taken.length > 0) session.acknowledge(sent);

  return sentTo;
}

/**
 * Put the request on the item for the agent, saying what it warned of; when it went to no agent,
 * its prompt is fetched and copied to paste into one, without holding up the send.
 */
export async function postRequest(item: ItemDetail, input: EditInput): Promise<EditReceipt> {
  const receipt = await api.requestEdit(item.id, { ...input, locale: currentLocale() });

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
