import { Option } from "effect";
import { useState, type RefObject } from "react";
import { toast } from "sonner";

import { sendSlashFeedback } from "@/components/feedback-dialog";
import type { PickedIdea } from "@/components/first-ideas";
import { useMessageDraft, type ReuseMessage } from "@/components/sent-message";

import {
  api,
  type AgentChoice,
  type AgentStatus,
  type Delivery,
  type EditInput,
  type EditReceipt,
  type ItemDetail,
  type Media,
  type ModelSettings,
} from "../../api.ts";
import { agentInstalled } from "../../hooks.ts";
import { currentLocale, useMessages } from "../../i18n/index.ts";
import type { PrepareFootage } from "../../lib/clip-edit.ts";
import { copyPrompt } from "../../lib/clipboard.ts";
import { validOutline, type CreativeRequest } from "../../lib/creative.ts";
import { cutOnCanvas } from "../../lib/cut-canvas.ts";
import { MOD_KEY } from "../../lib/edit-commands.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { feedbackCommand } from "../../lib/feedback.ts";
import { useFollowUp } from "../../lib/follow-up.ts";
import type { ModelPicks, PickModel } from "../../lib/models.ts";
import { draftTitle } from "../../lib/newVideo.ts";
import { errorText, sendFailed } from "../../lib/notify.ts";
import { requestNumber, type ChatPrompt } from "../../lib/requests.ts";
import { sendingRun, sentRun, settledRun, type OnRun } from "../../lib/run.ts";
import { shotNumbers, validPlan } from "../../lib/storyboard.ts";
import { cutRef, isEmptyTarget, type Target } from "../../lib/target.ts";
import { AttachmentChips, attachedReferences, type Attachments } from "./attachments.tsx";
import {
  releaseRequestKey,
  requestFingerprint,
  requestKeyFor,
  selectionChip,
  selectionCounts,
  selectionItems,
} from "./canvas-data.ts";
import { ComposerBox, scopeOf } from "./composer-box.tsx";
import { usePlanning } from "./planning-context.ts";
import { useSelectedCanvas } from "./story-selection.ts";

/** The agent to send to: the workspace default if it is installed, else one that is. */
export function preferredAgent(
  preferred: AgentChoice | undefined,
  statuses: ReadonlyArray<AgentStatus> | undefined,
): AgentChoice {
  if (statuses === undefined) return preferred ?? "queue";

  const usable = (agent: AgentChoice) => agent === "queue" || agentInstalled(statuses, agent);

  if (preferred !== undefined && usable(preferred)) return preferred;

  return statuses.find((status) => status.installed)?.agent ?? "queue";
}

/** The request as the server takes it, with only the parts of the target that are set. */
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
) {
  const input: EditInput = { body, agent, delivery, ...settings };

  if (revision) input.revision = revision;

  if (versions > 1) input.variants = versions;

  if (attachments.length > 0) input.attachments = [...attachments];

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

/**
 * A video still untitled, such as one whose first request was only a link, takes its title from
 * the next request it gets.
 */
function nameUntitled(item: ItemDetail, request: string, onItem: (item: ItemDetail) => void) {
  Option.match(draftTitle(request), {
    onNone: () => undefined,
    onSome: (title) => void api.updateItem(item.id, { title }).then(onItem, sendFailed),
  });
}

export interface ComposerProps {
  blocked?: boolean;
  item: ItemDetail;
  media: Media | undefined;
  revision?: string | undefined;
  prepare?: PrepareFootage | undefined;
  hasContent: boolean;
  target: Target;
  statuses: ReadonlyArray<AgentStatus> | undefined;
  /** Where requests go; the frame's box prompt sends to the same one. */
  agent: AgentChoice;
  /** The model and effort picked for each agent. */
  picks: ModelPicks;
  onPick: PickModel;
  /** An agent is working on this item, so an empty composer offers to stop it. */
  running: boolean;
  steering: boolean;
  prompt: ChatPrompt;
  reuse: ReuseMessage;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** Files going with the next request. */
  files: Attachments;
  onItem: (item: ItemDetail) => void;
  onRun: OnRun;
  onClearTarget: () => void;
  onStop: () => void;
  /** A request went out, so whatever the panel shows, the chat with its run should show. */
  onSent?: () => void;
}

/**
 * Where an edit is asked for. It shows what the request points at, offers a few starting
 * points, and sends to the chosen agent (or copies a prompt to paste into one).
 */
export function Composer({
  blocked,
  item,
  media,
  revision,
  prepare,
  hasContent,
  target,
  statuses,
  agent,
  picks,
  onPick,
  running,
  steering,
  prompt: { answering, suggestion },
  inputRef,
  reuse,
  files,
  onItem,
  onRun,
  onClearTarget,
  onStop,
  onSent,
}: ComposerProps) {
  const [draft, setBody] = useMessageDraft(reuse, inputRef);
  const controller = usePlanning();
  const creative = controller?.page.creative;
  const selected = useSelectedCanvas();
  const activeSelection = !answering && creative?.plan ? selected : undefined;
  const cutTarget = activeSelection?.selection;

  const shots =
    activeSelection && cutTarget ? { ...activeSelection, selection: cutTarget } : undefined;

  const body = activeSelection?.text ?? draft;
  const [picked, setPicked] = useState<PickedIdea>();
  const [sending, setSending] = useSessionField("sending");
  const [versions, setVersions] = useSessionField("versions");
  const [history] = useSessionField("history");
  const [caption] = useSessionField("caption");
  const [, setPick] = useSessionField("storyPick");
  const [, setJump] = useSessionField("storyJump");
  const t = useMessages();
  const mode = useFollowUp();
  const text = body.trim();
  const scope = scopeOf(target, hasContent);
  const cut = cutRef(target);
  const onCanvasCut = Option.isSome(cut) ? cutOnCanvas(item, cut.value) : Option.none();

  const openCut =
    Option.isSome(onCanvasCut) && !blocked && !history && !caption
      ? () => {
          const { pick, selected: positions, shotIds } = onCanvasCut.value;
          const [first, ...rest] = positions;

          if (first === undefined) return;

          setPick({ id: pick.id, index: pick.index, version: pick.version });
          setJump({ version: pick.version, target: { selected: [first, ...rest], shotIds } });
        }
      : undefined;

  const scene =
    scope === "whole" && item.sequence !== undefined && item.id !== item.sequence.parent;

  function creativeHint(request: CreativeRequest) {
    if (shots) return shots.selection.styleFrames ? t.story.colorAsk : t.story.ask;

    if (request.plan) return t.creative.boardPlaceholder;

    if (request.outline) return t.creative.outlinePlaceholder;

    return request.kind === "ideas" ? t.creative.ideasPlaceholder : t.creative.pickPlaceholder;
  }

  const planning = answering ? undefined : creative;

  const boardPage =
    planning && controller !== undefined && controller.page.kind === "board"
      ? controller.page
      : undefined;

  const boardVersion = boardPage?.version;

  const boardIndex =
    boardPage !== undefined && boardVersion !== undefined
      ? boardPage.book.versions.indexOf(boardVersion)
      : -1;

  const boardBase =
    boardPage !== undefined && boardVersion !== undefined && boardIndex >= 0
      ? t.creative.boardBase(t.creative.version(boardIndex + 1), boardPage.plan.title)
      : undefined;

  const usable =
    (!planning?.outline || validOutline(planning.outline)) &&
    (!planning?.plan || validPlan(planning.plan));

  const ready =
    usable &&
    !blocked &&
    text !== "" &&
    !sending &&
    files.uploading === 0 &&
    (!planning || !controller?.disabled) &&
    (!activeSelection ||
      (!activeSelection.pending && !running && Option.isNone(feedbackCommand(text))));

  const attaching = files.uploading > 0 || attachedReferences(item, files.paths).length > 0;
  const settings = picks[agent];

  async function send(delivery: Delivery) {
    if (!ready) return;

    if (controller && planning && Option.isNone(feedbackCommand(text))) {
      if (activeSelection) {
        activeSelection.dispatch({ type: "submit", send: controller.revise });

        return;
      }

      try {
        if (await controller.chat(text)) setBody((value) => (value === body ? "" : value));
      } catch (error) {
        sendFailed(error);
      }

      return;
    }

    setSending(true);

    try {
      const attached = attachedReferences(item, files.paths).map((reference) => reference.path);

      const sentTo = await sendRequest(
        item,
        editInput(text, agent, settings, media, target, versions, attached, delivery, revision),
        onItem,
        onRun,
        prepare,
      );

      if (sentTo === "kept") return;

      if (!planning && sentTo === "item" && item.doc.title === t.newItem.untitled) {
        nameUntitled(item, picked?.prompt === text ? picked.title : text, onItem);
      }

      if (!shots) setBody((current) => (current === body ? "" : current));
      setPicked(undefined);
      onSent?.();

      if (sentTo === "item") {
        // Versions cost a run each, so the next request is a single edit unless asked again.
        setVersions((current) => (current === versions ? 1 : current));
        onClearTarget();
        files.clear();
      }
    } catch (cause) {
      sendFailed(cause);
    } finally {
      setSending(false);
    }
  }

  return (
    <ComposerBox
      scope={scope}
      planning={!!planning}
      // Starting points help a first request, and one for a marked part; once the chat has
      // requests, they only crowd it.
      ideas={!answering && !(isEmptyTarget(target) && item.doc.feedback.length > 0)}
      target={target}
      selectionLabel={
        activeSelection && activeSelection.items.length > 0 && controller?.page.kind === "board"
          ? selectionChip(
              selectionCounts(
                selectionItems(
                  controller.canvas,
                  controller.page.book,
                  controller.page.key,
                  controller.page.plan.shots.length,
                ),
                activeSelection.items,
                activeSelection.selection?.selected.length ?? 0,
              ),
              t.canvas.selection,
            ) || undefined
          : shots
            ? (shots.selection.styleFrames
                ? t.story.colorResult(shotNumbers(shots.selection.selected))
                : t.story.selection(shotNumbers(shots.selection.selected))) +
              (shots.selection.region ? " · " + t.story.region : "")
            : undefined
      }
      onClearTarget={
        activeSelection ? () => activeSelection.dispatch({ type: "cancel" }) : onClearTarget
      }
      onOpenCut={openCut}
      body={body}
      onBody={
        activeSelection
          ? (value) => activeSelection.dispatch({ type: "write", text: value })
          : setBody
      }
      suggestion={
        planning || !isEmptyTarget(target) || attaching || (steering && mode === "queue")
          ? undefined
          : Option.getOrUndefined(suggestion)
      }
      onIdea={(idea) => {
        setBody(idea.prompt);
        setPicked(idea);
      }}
      placeholder={
        answering
          ? steering && mode === "queue"
            ? t.composer.answerNow(`${MOD_KEY}Enter`)
            : t.composer.placeholder.answer
          : planning
            ? creativeHint(planning)
            : scene
              ? t.scenes.prompt
              : t.composer.placeholder[scope]
      }
      chips={
        attaching || boardBase !== undefined ? (
          <>
            {attaching ? <AttachmentChips item={item} files={files} /> : null}
            {boardBase !== undefined && (
              <span
                className="min-w-0 flex-1 truncate text-xs font-normal text-muted-foreground"
                title={boardBase}
              >
                {boardBase}
              </span>
            )}
          </>
        ) : null
      }
      onFiles={files.add}
      ready={ready}
      sending={sending}
      followUp={steering && !planning ? mode : undefined}
      onSend={(delivery) => void send(delivery)}
      onStop={running ? Option.some(onStop) : Option.none()}
      versions={versions}
      onVersions={setVersions}
      statuses={statuses}
      agent={agent}
      picks={picks}
      onPick={onPick}
      inputRef={inputRef}
    />
  );
}
