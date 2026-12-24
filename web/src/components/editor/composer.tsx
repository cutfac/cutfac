import { Option } from "effect";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import type { PickedIdea } from "@/components/first-ideas";
import { attachPointer } from "@/components/item-pointer-provider";
import { useMessageDraft, type ReuseMessage } from "@/components/sent-message";

import { videoId } from "../../../../src/core/sceneSchema.ts";
import {
  type AgentChoice,
  type AgentStatus,
  type Delivery,
  type ItemDetail,
  type ItemPointer,
  type Media,
} from "../../api.ts";
import { agentInstalled } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import { takeBlankCanvasDraft } from "../../lib/blank-canvas-draft.ts";
import type { PrepareFootage } from "../../lib/clip-edit.ts";
import { validOutline, type CreativeRequest } from "../../lib/creative.ts";
import { MOD_KEY } from "../../lib/edit-commands.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { feedbackCommand } from "../../lib/feedback.ts";
import { useFollowUp } from "../../lib/follow-up.ts";
import { captureFrame } from "../../lib/frame-capture.ts";
import { saveDetails } from "../../lib/item-details.ts";
import { pointerOf, type PointerInput } from "../../lib/item-pointer.ts";
import type { ModelPicks, PickModel } from "../../lib/models.ts";
import { draftTitle } from "../../lib/newVideo.ts";
import { sendFailed } from "../../lib/notify.ts";
import { partGate, type SelectionFilm } from "../../lib/part-gate.ts";
import {
  addDraftPointer,
  remainingPointers,
  removeDraftPointer,
  requestPointers,
} from "../../lib/pointer-draft.ts";
import { releaseParts } from "../../lib/pointer-frames.ts";
import { alreadyPosted, takeHandedPointers, type FirstDraft } from "../../lib/pointer-handoff.ts";
import type { ChatPrompt } from "../../lib/requests.ts";
import type { OnRun } from "../../lib/run.ts";
import { shotNumbers, validPlan } from "../../lib/storyboard.ts";
import { cutRef, isEmptyTarget, type Target } from "../../lib/target.ts";
import { AttachmentChips, attachedReferences, type Attachments } from "./attachments.tsx";
import { selectionChip, selectionCounts, selectionItems } from "./canvas-data.ts";
import { ComposerBox, scopeOf } from "./composer-box.tsx";
import { KeptRow } from "./kept-row.tsx";
import { usePlanning } from "./planning-context.ts";
import { editInput, sendRequest, sendWithDraftPointers } from "./request-send.ts";
import type { SelectionGrip } from "./selection-pill.tsx";
import { useSelectedCanvas } from "./story-selection.ts";
import { useOpenCutOnCanvas } from "./use-open-cut.ts";

export { editInput, postRequest, sendRequest, type SentTo } from "./request-send.ts";

export const PinPlanningChat = createContext<((pinned: boolean) => void) | undefined>(undefined);

/** The agent to send to: the workspace default if it is installed, else one that is. */
export function preferredAgent(
  preferred: AgentChoice | undefined,
  statuses: ReadonlyArray<AgentStatus> | undefined,
): AgentChoice {
  if (preferred === undefined) return "queue";

  if (statuses === undefined) return preferred;

  if (preferred === "antigravity")
    return statuses.some((s) => s.agent === preferred && s.installed && !s.outdated)
      ? preferred
      : "queue";

  if (preferred === "queue" || agentInstalled(statuses, preferred)) return preferred;

  return statuses.find((status) => status.installed)?.agent ?? "queue";
}

/**
 * A video still untitled, such as one whose first request was only a link, takes its title from
 * the next request it gets.
 */
function nameUntitled(item: ItemDetail, request: string) {
  Option.match(draftTitle(request), {
    onNone: () => undefined,
    onSome: (title) => void saveDetails(item, { title }, true).catch(sendFailed),
  });
}

export interface ComposerProps {
  blocked?: boolean;
  item: ItemDetail;
  media: Media | undefined;
  revision?: string | undefined;
  selectionFilm?: SelectionFilm;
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
  onRun: OnRun;
  onClearTarget: () => void;
  onStop: () => void;
  onReveal?: () => void;
  editorRequest?: () => (feedbackId: string) => Promise<void>;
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
  selectionFilm,
  prepare,
  hasContent,
  target,
  statuses,
  agent,
  picks: defaults,
  onPick,
  running,
  steering,
  prompt: { answering, suggestion },
  inputRef,
  reuse,
  files,
  onRun,
  onClearTarget,
  onStop,
  onReveal,
  editorRequest,
}: ComposerProps) {
  const [draft, setBody] = useMessageDraft(reuse, inputRef);
  const controller = usePlanning();
  const creative: CreativeRequest | undefined = controller?.page.creative;
  const selected = useSelectedCanvas();

  const activeSelection =
    !answering && (creative?.plan || controller?.page.kind === "blank") ? selected : undefined;

  const cutTarget = activeSelection?.selection;

  const shots =
    activeSelection && cutTarget ? { ...activeSelection, selection: cutTarget } : undefined;

  const crossRow = (activeSelection?.cuts.length ?? 0) > 0;

  const body = activeSelection?.text ?? draft;
  const [picked, setPicked] = useState<PickedIdea>();
  const session = useEditorSession();
  const firstDraft = useSyncExternalStore(session.subscribe, () => session.firstDraft);
  const restored = firstDraft?.pick;
  const picks = restored?.agent === agent ? { ...defaults, [agent]: restored.settings } : defaults;
  const [sending, setSending] = useSessionField("sending");
  const [versions, setVersions] = useSessionField("versions");
  const [pointers, setPointers] = useSessionField("pointers");
  const t = useMessages();
  const mode = useFollowUp();
  const text = body.trim();
  const retrying = firstDraft !== undefined && body === firstDraft.message;
  const scope = scopeOf(target, hasContent);
  const openCut = Option.getOrUndefined(useOpenCutOnCanvas(item, target, blocked === true));

  const scene =
    scope === "whole" && item.sequence !== undefined && item.id !== item.sequence.parent;

  function creativeHint(request: CreativeRequest) {
    if (crossRow) return t.canvasSelect.crossRowComposerHint;

    if (shots) return shots.selection.styleFrames ? t.story.colorAsk : t.story.ask;

    if (controller?.page.kind === "blank") return t.creative.auto;

    if (request.plan) return t.creative.boardPlaceholder;

    if (request.outline) return t.creative.outlinePlaceholder;

    return request.kind === "ideas" ? t.creative.ideasPlaceholder : t.creative.pickPlaceholder;
  }

  const planning = answering ? undefined : creative;

  const boardPage =
    planning && (controller?.page.kind === "board" || controller?.page.kind === "blank")
      ? controller.page
      : undefined;

  const boardVersion = boardPage?.version;

  const boardIndex =
    boardPage !== undefined && boardVersion !== undefined
      ? boardPage.book.versions.indexOf(boardVersion)
      : -1;

  const boardBase =
    boardPage?.kind === "board" && boardVersion !== undefined && boardIndex >= 0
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
    !crossRow &&
    files.uploading === 0 &&
    (!planning || !controller?.disabled) &&
    (!activeSelection ||
      (!activeSelection.pending && !running && Option.isNone(feedbackCommand(text))));

  const attaching = files.uploading > 0 || attachedReferences(item, files.paths).length > 0;
  const settings = picks[agent];

  const pointerInput: PointerInput = {
    ownerId: item.id,
    pointers: requestPointers(pointers),
    onAdd: (pointer) =>
      setPointers((attached) => addDraftPointer(attached, pointer, crypto.randomUUID())),
    onRemove: (id) => setPointers((attached) => removeDraftPointer(attached, id)),
  };

  const pinChat = useContext(PinPlanningChat);

  const hydrated = useSyncExternalStore(
    session.subscribe,
    () => session.item?.id === item.id && session.item.doc.created === item.doc.created,
  );

  const receive = useEffectEvent((incoming: ReadonlyArray<ItemPointer>, first?: FirstDraft) => {
    if (first) {
      if (alreadyPosted(item, first)) return releaseParts(incoming);

      if (session.get("message") === "") {
        session.restoreFirstDraft(first);
        // Picking just the agent saves only this chat's choice, not the global model defaults.
        onPick(first.agent);

        for (const path of first.attachments) files.attach(path);
      }
    }

    for (const pointer of incoming)
      attachPointer(
        { ...pointerInput, pointers: requestPointers(session.get("pointers")) },
        pointer,
      );

    session.set("tab", "chat");
    onReveal?.();
    pinChat?.(true);
  });

  useEffect(() => {
    if (!hydrated) return;
    takeBlankCanvasDraft(item.id, session);

    return takeHandedPointers(item.id, (incoming, first) => receive(incoming, first));
  }, [hydrated, item.id, session]);

  function grip(): SelectionGrip | undefined {
    if (item.id !== videoId(item.id)) return;

    const off = t.pointers.gripOff;

    const gate = partGate({ item, film: selectionFilm, revision, off });

    if ("reason" in gate) return gate;

    if (isEmptyTarget(target) || target.lost) return { reason: off.noFilm };

    return {
      capture() {
        const key = crypto.randomUUID();
        const { start: timecode, end, region } = target;
        const shot = cutRef(target);

        const pointer = {
          ...pointerOf({ id: item.id, created: item.doc.created }),
          part: {
            key,
            revision: gate.revision,
            ...(!region && Option.isSome(shot) && { shot: shot.value }),
            ...(timecode !== undefined && { timecode }),
            ...(end !== undefined && { end }),
            ...(region && { region }),
          },
        };

        return { key, pointer, frame: captureFrame(session.player) };
      },
    };
  }

  async function send(delivery: Delivery) {
    if (!ready) return;

    if (controller && planning && Option.isNone(feedbackCommand(text))) {
      if (activeSelection) {
        activeSelection.dispatch({ type: "submit", send: controller.revise });

        return;
      }

      if (!retrying) {
        try {
          if (await controller.chat(text)) setBody((value) => (value === body ? "" : value));
        } catch (error) {
          sendFailed(error);
        }

        return;
      }
    }

    const land = editorRequest?.();
    const accepted = (_item: ItemDetail, id: string) => land?.(id);
    setSending(true);

    try {
      const attached = attachedReferences(item, files.paths).map((reference) => reference.path);

      const request = (taken: ReadonlyArray<ItemPointer>) =>
        editInput(
          text,
          agent,
          settings,
          media,
          target,
          versions,
          attached,
          delivery,
          revision,
          taken,
        );

      // An answer goes to the question; the videos attached wait for the next request.
      const sentTo = answering
        ? await sendRequest(item, request([]), accepted, onRun, prepare)
        : await sendWithDraftPointers(session, item, request, accepted, onRun, prepare);

      if (sentTo === "kept") return;

      if (!planning && sentTo === "item" && item.doc.title === t.newItem.untitled) {
        nameUntitled(item, picked?.prompt === text ? picked.title : text);
      }

      if (!shots) setBody((current) => (current === body ? "" : current));
      setPicked(undefined);
      session.set("tab", "chat");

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

  const box = (
    <ComposerBox
      scope={scope}
      planning={!!planning}
      // Starting points help a first request, and one for a marked part; once the chat has
      // requests, they only crowd it.
      ideas={!answering && !(isEmptyTarget(target) && item.doc.feedback.length > 0)}
      target={target}
      grip={grip()}
      selectionLabel={
        activeSelection && activeSelection.items.length > 0 && boardPage && controller
          ? selectionChip(
              selectionCounts(
                selectionItems(
                  controller.canvas,
                  boardPage.book,
                  boardPage.key,
                  boardPage.kind === "board" ? boardPage.plan.shots.length : 0,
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
      pointerInput={answering ? undefined : pointerInput}
      onFiles={files.add}
      ready={ready}
      readOnly={crossRow}
      sending={sending}
      followUp={steering && !planning ? mode : undefined}
      onSend={(delivery) => void send(delivery)}
      onStop={running ? Option.some(onStop) : Option.none()}
      versions={versions}
      onVersions={setVersions}
      statuses={statuses}
      agent={agent}
      picks={picks}
      onPick={(next, choice) => {
        session.clearFirstPick();
        onPick(next, choice);
      }}
      inputRef={inputRef}
    />
  );

  function pinned(pointer: ItemPointer) {
    const entry = pointers.find((attached) => attached.pointer === pointer);

    if (entry) setPointers((current) => remainingPointers(current, [entry.token]));
  }

  return (
    <KeptRow item={item} inputRef={inputRef} onPinned={pinned}>
      {box}
    </KeptRow>
  );
}
