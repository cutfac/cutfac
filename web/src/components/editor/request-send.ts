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
import { filmStore } from "../../lib/film-store.ts";
import { itemStore, StaleWrite, writeItem, type Group } from "../../lib/item-store.ts";
import { errorText } from "../../lib/notify.ts";
import { inPlanningLane } from "../../lib/planning-lane.ts";
import { pointerTokens, requestPointers } from "../../lib/pointer-draft.ts";
import { FRAME_WAIT_MS, frameToken, pinFrames, releaseFrame } from "../../lib/pointer-frames.ts";
import { requestKeys } from "../../lib/pointer-handoff.ts";
import { requestNumber } from "../../lib/requests.ts";
import { sendingRun, sentRun, settledRun, type LiveRun, type OnRun } from "../../lib/run.ts";
import { cutRef, type Target } from "../../lib/target.ts";
import { releaseRequestKey, requestFingerprint, requestKeyFor } from "./canvas-data.ts";
import { checkpointed } from "./pick-identity.ts";
import { planningSelection, selectionChanged } from "./planning-selection.ts";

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

type Accepted = (item: ItemDetail, feedbackId: string) => void | Promise<void>;

interface SendOptions {
  readonly skipAutoCopy?: boolean;
}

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
  onAccepted: Accepted | undefined,
  onRun: OnRun,
  prepare?: PrepareFootage,
  canSend?: () => boolean,
  options?: SendOptions,
): Promise<SentTo> {
  const feedback = feedbackCommand(input.body);

  // `/feedback` is for the people who make Cutfac, so it never reaches the agent or the item.
  if (Option.isSome(feedback)) {
    return (await sendSlashFeedback(feedback.value, input.agent)) ? "team" : "kept";
  }

  const unpin = pinFrames(input.pointers ?? []);
  const store = itemStore(item.id, item);
  const ticket = store.ticket();
  let pending: LiveRun["sending"];

  const clearSending = () => {
    if (pending === undefined) return;
    const mine = pending;
    pending = undefined;
    onRun((run) => (run.sending === mine ? settledRun(run) : run));
  };

  try {
    if (store.dirty) await store.settled();

    const settled = store.data ?? item;

    if (!store.current(ticket) || settled.doc.created !== item.doc.created) return "kept";
    onRun((run) => {
      const next = sendingRun(run, settled, input);

      if (next !== run) pending = next.sending;

      return next;
    });
    const selected = input.timecode !== undefined || input.region !== undefined;
    const prepared = prepare && selected ? await prepare() : undefined;
    const ready: EditInput = prepared ? { ...input, ...prepared } : input;

    const receipt = store.current(ticket)
      ? await postRequest(settled, ready, undefined, canSend, options)
      : undefined;

    if (!store.current(ticket) || !receipt) {
      clearSending();

      return "kept";
    }

    const landing = onAccepted?.(receipt.item, receipt.feedbackId);
    onRun((run) => sentRun(run, receipt, ready));
    await landing;

    return "item";
  } catch (cause) {
    clearSending();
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
  onAccepted: Accepted | undefined,
  onRun: OnRun,
  prepare?: PrepareFootage,
  options?: SendOptions,
): Promise<SentTo> {
  const taken = session.get("pointers");
  const sent = { id: item.id, created: item.doc.created, pointerTokens: pointerTokens(taken) };
  const input = request(requestPointers(taken));

  const ready = withFirstCreative(input, session.firstDraft);
  const sentTo = await sendRequest(item, ready, onAccepted, onRun, prepare, undefined, options);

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
  canSend?: () => boolean,
  options?: SendOptions,
): Promise<EditReceipt | undefined> {
  const { pointers } = input;
  const store = itemStore(item.id, item);
  const ticket = store.ticket();
  const planned = input.creative || input.storyboard || input.canvas;
  const base = input.storyboard?.base ?? input.creative?.base;
  const target = planned ? item : (store.data ?? item);

  if (target.doc.created !== item.doc.created) return undefined;

  const body = {
    ...input,
    requestKey,
    ...(pointers !== undefined && { pointers: await withFrames(pointers) }),
    locale: currentLocale(),
  };

  if (!store.current(ticket)) return undefined;

  if (planned && store.dirty) await store.settled();

  const write = async (signal?: AbortSignal) => {
    if (!store.current(ticket) || (planned && store.data?.doc.created !== item.doc.created)) return;
    const owns: Group[] = ["item", "run"];

    const prepare = (latest: ItemDetail) => {
      const draft = latest.planning?.drafts.find((entry) => entry.base === base);

      if (draft && draft.value.kind !== "ideas") owns[2] = "planning";
      else owns.length = 2;

      return planned ? planningSelection(body, target, latest) : body;
    };

    const initial = prepare(store.data ?? target);

    if (!initial) {
      selectionChanged();

      return;
    }

    let ready = initial;
    let staleFilm = false;

    try {
      return await writeItem(item.id, {
        owns,
        send: async (match) => {
          signal?.throwIfAborted();

          if (canSend && !canSend()) return;

          const receipt = await api.requestEdit(
            item.id,
            {
              ...ready,
              ifMatch: {
                owner: item.doc.created ?? "",
                ...(planned && { planning: match.planning }),
              },
            },
            signal,
          );

          signal?.throwIfAborted();

          return receipt;
        },
        accept: (result) => {
          if (result && checkpointed(result.item, result.feedbackId, base)) owns[2] = "planning";

          return result?.item;
        },
        onStale: (fresh, error) => {
          if (signal?.aborted) return "drop";

          if (error.part === "film") {
            staleFilm = true;

            return "notify";
          }

          if (planned) {
            const retry = prepare(fresh);

            if (!retry) {
              selectionChanged();

              return "drop";
            }

            ready = retry;
          }

          const media = item.media.find((file) => file.name === input.media);
          const current = fresh.media.find((file) => file.name === input.media);

          if (media?.size !== current?.size || media?.mtime !== current?.mtime) return "notify";

          for (const path of input.attachments ?? []) {
            const seen = item.references.find((reference) => reference.path === path);
            const file = fresh.references.find((reference) => reference.path === path);

            if (!seen || file?.size !== seen.size || file.mtime !== seen.mtime) return "notify";
          }

          return "retry";
        },
      });
    } catch (cause) {
      if (cause instanceof StaleWrite && staleFilm)
        await filmStore(item.id)
          .refresh()
          .catch(() => undefined);
      throw cause;
    }
  };

  const receipt = planned ? await inPlanningLane(item.id, write) : await write();

  if (!receipt || !store.current(ticket)) return undefined;

  if (planned) {
    await store.settled();

    if (!store.current(ticket)) return undefined;
  }

  releaseRequestKey(requestKeys, fingerprint);

  for (const pointer of pointers ?? []) if (pointer.part) releaseFrame(pointer.part.key);

  for (const warning of receipt.warnings) toast.warning(warning);

  if (receipt.sent === "queue" && !options?.skipAutoCopy) {
    copyPrompt(
      requestNumber(receipt.item, receipt.feedbackId),
      api.editPrompt(item.id, receipt.feedbackId).then(({ prompt }) => prompt),
      (cause) => toast.error(errorText(cause)),
    );
  }

  return receipt;
}
