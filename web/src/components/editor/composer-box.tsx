import { Option } from "effect";
import { ArrowUpIcon, ListPlusIcon, SquareIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { SlashFeedbackHint } from "@/components/feedback-dialog";
import { FirstIdeaChips, type PickedIdea } from "@/components/first-ideas";
import { AttachMenu, ItemPointerPicker } from "@/components/item-pointer-picker";
import { attachPointer } from "@/components/item-pointer-provider";
import { OutdatedAgentNote } from "@/components/outdated-agent";
import { Button } from "@/components/ui/button";
import { Dropzone, type DroppedFile } from "@/components/ui/dropzone";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { TrustNote } from "@/components/workspace-trust";
import { alternateDelivery, blurOnEscape, composing, sendEditOnEnter } from "@/lib/utils";

import { videoId } from "../../../../src/core/sceneSchema.ts";
import type { AgentChoice, AgentStatus, Delivery, ItemPointer } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { MOD_KEY } from "../../lib/edit-commands.ts";
import type { SavedExternalHandoff } from "../../lib/external-handoff.ts";
import { feedbackCommand, typingFeedbackCommand } from "../../lib/feedback.ts";
import { captureFrame } from "../../lib/frame-capture.ts";
import { pointerOf, type PointerInput } from "../../lib/item-pointer.ts";
import { statusOf, type ModelPicks, type PickModel } from "../../lib/models.ts";
import { partGate } from "../../lib/part-gate.ts";
import type { Player } from "../../lib/player.ts";
import type { PromptSuggestion } from "../../lib/requests.ts";
import { cutRef, hasRange, isEmptyTarget, type Target } from "../../lib/target.ts";
import { VersionsPicker } from "./composer-pickers.tsx";
import { useDictation } from "./dictation.tsx";
import { ExternalHandoffBanner, ExternalHandoffButton } from "./external-handoff.tsx";
import { ModelPicker } from "./model-picker.tsx";
import { PointerChips } from "./pointer-chips.tsx";
import { SelectionPill, type SelectionGrip } from "./selection-pill.tsx";

/** What the request points at, which picks the starting points and the placeholder. */
export type Scope = "new" | "box" | "range" | "whole";

export function scopeOf(target: Target, hasContent: boolean): Scope {
  if (!hasContent) return "new";

  if (target.region !== undefined) return "box";

  if (hasRange(target)) return "range";

  return "whole";
}

export function selectionGrip(
  target: Target,
  player: Player,
  source: Parameters<typeof partGate>[0],
): SelectionGrip | undefined {
  const { item, off } = source;

  if (item.id !== videoId(item.id)) return;

  const gate = partGate(source);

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

      return { key, pointer, frame: captureFrame(player) };
    },
  };
}

export interface ComposerBoxProps {
  scope: Scope;
  planning?: boolean;
  selectionLabel?: string | undefined;
  grip?: SelectionGrip | undefined;
  /** Starting points to fill the box from, for a first request or one about a marked part. */
  ideas: boolean;
  target: Target;
  onClearTarget: () => void;
  onOpenCut?: (() => void) | undefined;
  body: string;
  onBody: (body: string) => void;
  /** One of the first videos the agent suggests was picked, and fills the box. */
  onIdea: (idea: PickedIdea) => void;
  placeholder: string;
  suggestion?: PromptSuggestion | undefined;
  /** The files going with the request, in the box above what is written. */
  chips: ReactNode;
  /** Other workspace videos attached to this request. */
  pointerInput?: PointerInput | undefined;
  onFiles: (files: ReadonlyArray<DroppedFile>) => void;
  ready: boolean;
  readOnly?: boolean;
  sending: boolean;
  followUp?: Delivery | undefined;
  onSend: (delivery: Delivery) => void;
  onHandoff?: (() => void) | undefined;
  handoff?: SavedExternalHandoff | undefined;
  onDismissHandoff?: () => void;
  /** Offered in place of send while the box is empty, when there is a run to stop. */
  onStop: Option.Option<() => void>;
  versions: number;
  onVersions: (versions: number) => void;
  statuses: ReadonlyArray<AgentStatus> | undefined;
  agent: AgentChoice;
  picks: ModelPicks;
  onPick: PickModel;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

/**
 * The box a request is written in, with what it points at, files to send with it, and the agent
 * and number of versions it goes to. Sending is the caller's.
 */
export function ComposerBox({
  scope,
  planning = false,
  selectionLabel,
  grip,
  ideas,
  target,
  onClearTarget,
  onOpenCut,
  body,
  onBody,
  onIdea,
  placeholder,
  suggestion,
  chips,
  pointerInput,
  onFiles,
  ready,
  readOnly = false,
  sending,
  followUp,
  onSend,
  onHandoff,
  handoff,
  onDismissHandoff,
  onStop,
  versions,
  onVersions,
  statuses,
  agent,
  picks,
  onPick,
  inputRef,
}: ComposerBoxProps) {
  const t = useMessages();
  const openFiles = useRef<() => void>(null);
  const [choosing, setChoosing] = useState(false);
  const owner = pointerInput?.ownerId;
  const ownerId = owner === undefined ? undefined : videoId(owner);
  const attached = !!pointerInput?.pointers.length;
  const shownIdeas = ideas ? t.composer.ideas[scope] : [];
  const status = statusOf(statuses, agent);
  const stop = body.trim() === "" ? onStop : Option.none();
  const voice = useDictation({ body, onBody, agent, inputRef, enabled: !sending && !readOnly });
  const [dismissed, setDismissed] = useState<string>();

  const shown =
    !readOnly &&
    !attached &&
    body === "" &&
    !voice.locked &&
    !sending &&
    suggestion?.id !== dismissed
      ? suggestion
      : undefined;

  const send = (delivery: Delivery) => {
    if (voice.locked || !ready) return;

    voice.cancel();
    onSend(attached ? "queue" : delivery);
  };

  const live =
    (followUp !== undefined || (attached && Option.isSome(onStop))) && !typingFeedbackCommand(body);

  const waiting = live && attached;
  const primary = waiting ? "queue" : live && followUp ? followUp : "steer";
  const alternate = alternateDelivery(primary);
  const sendKey = sendEditOnEnter(primary, send, blurOnEscape);
  const sendLabel = live ? `${t.composer.delivery[primary]} (Enter)` : t.composer.send;

  function add(pointer: ItemPointer) {
    if (pointerInput) attachPointer(pointerInput, pointer);
  }

  function accept() {
    const input = inputRef.current;

    if (readOnly || !shown || !input || input.value !== "") return;

    setDismissed(shown.id);
    input.focus();

    // Inserting as a native edit lets Undo remove the suggestion in one step.
    if (!document.execCommand("insertText", false, shown.text)) onBody(shown.text);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      readOnly ||
      !shown ||
      composing(event) ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return sendKey(event);

    if (event.key === "Tab") {
      event.preventDefault();
      accept();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setDismissed(shown.id);
    } else sendKey(event);
  }

  return (
    <Dropzone
      paste
      label={t.attachments.drop.composer}
      openRef={openFiles}
      onFiles={onFiles}
      pointerLabel={ownerId === undefined ? t.creative.startFromVideo : t.pointers.attach}
      onPointerDrop={pointerInput && add}
    >
      {pointerInput && (
        <ItemPointerPicker
          input={{ ...pointerInput, ownerId, onAdd: add }}
          open={choosing}
          onOpenChange={setChoosing}
          inputRef={inputRef}
        />
      )}
      <div className="flex flex-col gap-2 p-3">
        {readOnly || shownIdeas.length === 0 ? null : (
          <div className="flex flex-col gap-1.5">
            <p className="px-1 text-xs font-medium text-muted-foreground">
              {t.composer.ideasHeading}
            </p>
            {scope === "new" ? (
              <FirstIdeaChips
                fallback={shownIdeas}
                onPick={(idea) => {
                  if (readOnly) return;
                  onIdea(idea);
                  inputRef.current?.focus();
                }}
              />
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {shownIdeas.map((idea) => (
                  <Button
                    key={idea}
                    variant="soft"
                    pill
                    size="xs"
                    disabled={readOnly}
                    onClick={() => {
                      if (readOnly) return;
                      onBody(idea);
                      inputRef.current?.focus();
                    }}
                  >
                    {idea}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
        <SelectionPill
          target={target}
          selectionLabel={selectionLabel}
          grip={grip}
          inputRef={inputRef}
          onClearTarget={onClearTarget}
          onOpenCut={onOpenCut}
        />
        {/* The text on top and the + and send in a row under it, as in Aside and the Codex app. */}
        <InputGroup variant="floating">
          {/* Files sent with the request sit in the box, as in Claude and ChatGPT. */}
          {chips !== null || attached ? (
            <InputGroupAddon align="block-start" className={attached ? "flex-wrap" : undefined}>
              {chips}
              {pointerInput && attached && (
                <PointerChips pointers={pointerInput.pointers} onRemove={pointerInput.onRemove} />
              )}
            </InputGroupAddon>
          ) : null}
          <div className="flex w-full items-start">
            <InputGroupTextarea
              ref={inputRef}
              value={body}
              rows={1}
              placeholder={shown?.text ?? placeholder}
              aria-label={t.composer.request}
              aria-description={
                shown
                  ? `${shown.text} · ${t.composer.acceptSuggestion} (Tab) · ${t.composer.dismissSuggestion} (Esc)`
                  : undefined
              }
              readOnly={voice.locked || readOnly}
              onChange={(event) => {
                if (readOnly) return;
                voice.cancel();
                onBody(event.target.value);
              }}
              onKeyDown={onKeyDown}
            />
            {shown ? (
              <button
                type="button"
                tabIndex={-1}
                className="mt-2.5 mr-3 flex shrink-0 items-center rounded-lg p-0.5 hover:bg-muted focus-visible:bg-muted"
                aria-keyshortcuts="Tab"
                aria-label={t.composer.acceptSuggestion}
                title={t.composer.acceptSuggestion}
                onClick={accept}
              >
                <Kbd>Tab</Kbd>
              </button>
            ) : null}
          </div>
          <InputGroupAddon align="block-end">
            <AttachMenu
              files={() => openFiles.current?.()}
              choose={pointerInput && (() => setChoosing(true))}
            />
            {onHandoff ? (
              <div className="@container flex min-w-8 flex-1">
                <ExternalHandoffButton
                  ready={ready && !voice.locked && Option.isNone(feedbackCommand(body))}
                  onHandoff={() => {
                    voice.cancel();
                    onHandoff();
                  }}
                />
              </div>
            ) : (
              <span className="ml-auto" />
            )}
            {live && !waiting && !voice.locked && body.trim() !== "" ? (
              <InputGroupButton
                variant="quiet"
                size="xs"
                title={`${t.composer.delivery[alternate]} (${MOD_KEY}Enter)`}
                disabled={!ready}
                onClick={() => send(alternate)}
              >
                {t.composer.delivery[alternate]}
                <span className="text-xs">{MOD_KEY}↵</span>
              </InputGroupButton>
            ) : null}
            {readOnly ? null : voice.controls}
            {voice.locked ? null : Option.isSome(stop) ? (
              <InputGroupButton
                variant="secondary"
                size="icon-sm"
                aria-label={t.composer.stop}
                onClick={stop.value}
              >
                <SquareIcon />
              </InputGroupButton>
            ) : (
              <InputGroupButton
                variant="default"
                size="icon-sm"
                aria-label={sendLabel}
                title={sendLabel}
                disabled={!ready}
                onClick={() => send(primary)}
              >
                {primary === "queue" ? <ListPlusIcon /> : <ArrowUpIcon />}
              </InputGroupButton>
            )}
          </InputGroupAddon>
        </InputGroup>
        {handoff && onDismissHandoff && (
          <ExternalHandoffBanner handoff={handoff} onDismiss={onDismissHandoff} />
        )}
        {waiting && <p className="px-1 text-xs text-muted-foreground">{t.pointers.wait}</p>}
        {/* The settings for the request sit under it, quiet until pointed at. In a narrow chat the
            model's name gives way first. */}
        <div className="-mt-1 flex min-w-0 items-center gap-1">
          {!planning && <VersionsPicker value={versions} onChange={onVersions} />}
          <div className="ml-auto flex min-w-0 items-center gap-1">
            <ModelPicker statuses={statuses} agent={agent} picks={picks} onPick={onPick} />
          </div>
        </div>
        {typingFeedbackCommand(body) ? <SlashFeedbackHint /> : null}
        <TrustNote agent={agent} className="px-1 text-xs text-muted-foreground" />
        {Option.isNone(status) ? null : (
          <OutdatedAgentNote
            key={agent}
            status={status.value}
            className="px-1 text-xs text-muted-foreground"
          />
        )}
      </div>
    </Dropzone>
  );
}
