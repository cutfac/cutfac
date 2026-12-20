import { Option } from "effect";
import {
  ArrowUpIcon,
  LayersIcon,
  ListPlusIcon,
  PanelsTopLeftIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { toast } from "sonner";

import { AgentLogo } from "@/components/agent-logo";
import { SlashFeedbackHint } from "@/components/feedback-dialog";
import { FirstIdeaChips, type PickedIdea } from "@/components/first-ideas";
import { AttachMenu, ItemPointerPicker } from "@/components/item-pointer-picker";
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
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { TrustNote } from "@/components/workspace-trust";
import { alternateDelivery, blurOnEscape, composing, sendEditOnEnter } from "@/lib/utils";

import { videoId } from "../../../../src/core/sceneSchema.ts";
import {
  MAX_ITEM_POINTERS,
  type AgentChoice,
  type AgentStatus,
  type Delivery,
  type ItemPointer,
} from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { MOD_KEY } from "../../lib/edit-commands.ts";
import { typingFeedbackCommand } from "../../lib/feedback.ts";
import type { PointerInput } from "../../lib/item-pointer.ts";
import { sendDestination, statusOf, type ModelPicks, type PickModel } from "../../lib/models.ts";
import { MAX_VARIANTS, type PromptSuggestion } from "../../lib/requests.ts";
import { cutRef, describeTarget, hasRange, isEmptyTarget, type Target } from "../../lib/target.ts";
import { useDictation } from "./dictation.tsx";
import { ModelPicker } from "./model-picker.tsx";
import { PointerChips } from "./pointer-chips.tsx";

/** What the request points at, which picks the starting points and the placeholder. */
export type Scope = "new" | "box" | "range" | "whole";

export function scopeOf(target: Target, hasContent: boolean): Scope {
  if (!hasContent) return "new";

  if (target.region !== undefined) return "box";

  if (hasRange(target)) return "range";

  return "whole";
}

/** How many versions the agent should make of one request. */
export function VersionsPicker({
  value,
  onChange,
}: {
  value: number;
  onChange: (versions: number) => void;
}) {
  const t = useMessages();

  const counts = Array.from({ length: MAX_VARIANTS }, (_, index) => ({
    value: index + 1,
    label: t.composer.versions.count(index + 1),
  }));

  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger
        variant="ghost"
        size="sm"
        aria-label={`${t.composer.versions.label}: ${value}`}
      >
        <LayersIcon />
        <span className="tabular-nums">{t.composer.versions.count(value)}</span>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {counts.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export interface ComposerBoxProps {
  scope: Scope;
  planning?: boolean;
  selectionLabel?: string | undefined;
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
  sending: boolean;
  followUp?: Delivery | undefined;
  onSend: (delivery: Delivery) => void;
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

export function SendTarget({
  statuses,
  agent,
  picks,
}: Pick<ComposerBoxProps, "statuses" | "agent" | "picks">) {
  const t = useMessages();

  if (agent === "queue") return null;

  const destination = sendDestination(statuses, agent, picks, t);

  return (
    <span
      className="flex min-w-0 shrink items-center gap-1 text-xs font-medium text-muted-foreground"
      title={`${t.composer.agent}: ${destination}`}
    >
      <AgentLogo agent={agent} className="size-3.5 shrink-0" />
      <span className="truncate">{destination}</span>
    </span>
  );
}

/**
 * The box a request is written in, with what it points at, files to send with it, and the agent
 * and number of versions it goes to. Sending is the caller's.
 */
export function ComposerBox({
  scope,
  planning = false,
  selectionLabel,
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
  sending,
  followUp,
  onSend,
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
  const voice = useDictation({ body, onBody, agent, inputRef, enabled: !sending });
  const [dismissed, setDismissed] = useState<string>();

  const shown =
    !attached && body === "" && !voice.locked && !sending && suggestion?.id !== dismissed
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
    if (!pointerInput) return;

    if (pointer.item.id === ownerId) {
      toast(t.pointers.self, { duration: 1800 });

      return;
    }

    if (pointerInput.pointers.some((entry) => entry.item.id === pointer.item.id)) return;

    if (pointerInput.pointers.length >= MAX_ITEM_POINTERS) {
      toast(t.pointers.limit(MAX_ITEM_POINTERS));

      return;
    }

    pointerInput.onAdd(pointer);
  }

  function accept() {
    const input = inputRef.current;

    if (!shown || !input || input.value !== "") return;

    setDismissed(shown.id);
    input.focus();

    // Inserting as a native edit lets Undo remove the suggestion in one step.
    if (!document.execCommand("insertText", false, shown.text)) onBody(shown.text);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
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
        {shownIdeas.length === 0 ? null : (
          <div className="flex flex-col gap-1.5">
            <p className="px-1 text-xs font-medium text-muted-foreground">
              {t.composer.ideasHeading}
            </p>
            {scope === "new" ? (
              <FirstIdeaChips
                fallback={shownIdeas}
                onPick={(idea) => {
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
                    onClick={() => {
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
        {isEmptyTarget(target) && !selectionLabel ? null : (
          <div className="flex w-fit flex-wrap items-center gap-1">
            <span className="flex w-fit items-center gap-1 rounded-full bg-selection py-0.5 pr-0.5 pl-2.5 text-xs font-medium text-selection-foreground tabular-nums">
              {selectionLabel ??
                describeTarget(target, t.target.boxAt, (cut) => t.strip.cutsLabel(cut))}
              <Button
                variant="ghost"
                pill
                size="icon-xs"
                aria-label={t.composer.clear}
                onClick={onClearTarget}
              >
                <XIcon />
              </Button>
            </span>
            {onOpenCut && Option.isSome(cutRef(target)) ? (
              <Button
                variant="soft"
                pill
                size="xs"
                title={t.strip.openOnCanvasTip}
                onClick={onOpenCut}
              >
                <PanelsTopLeftIcon />
                {t.strip.openOnCanvas}
              </Button>
            ) : null}
          </div>
        )}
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
              readOnly={voice.locked}
              onChange={(event) => {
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
            <span className="ml-auto" />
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
            <SendTarget statuses={statuses} agent={agent} picks={picks} />
            {voice.controls}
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
