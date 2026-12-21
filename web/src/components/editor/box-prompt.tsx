import { ArrowUpIcon, ListPlusIcon, PaperclipIcon } from "lucide-react";
import { useRef } from "react";

import { SlashFeedbackHint } from "@/components/feedback-dialog";
import { Button } from "@/components/ui/button";
import { Dropzone } from "@/components/ui/dropzone";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { sendEditOnEnter } from "@/lib/utils";

import type { AgentChoice, AgentStatus, Delivery, ItemDetail } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { typingFeedbackCommand } from "../../lib/feedback.ts";
import { useFollowUp } from "../../lib/follow-up.ts";
import type { ModelPicks } from "../../lib/models.ts";
import { sendFailed } from "../../lib/notify.ts";
import { AttachmentChips, attachedReferences, type Attachments } from "./attachments.tsx";
import { SendTarget, VersionsPicker } from "./composer-pickers.tsx";
import type { SentTo } from "./composer.tsx";
import { useDictation } from "./dictation.tsx";

/** Asking about the box just drawn on the frame, from a small request box beside it. */
export interface BoxAsk {
  readonly item: ItemDetail;
  /** Where the request goes: the agent picked in the chat, or a prompt to copy. */
  readonly agent: AgentChoice;
  readonly statuses: ReadonlyArray<AgentStatus> | undefined;
  readonly picks: ModelPicks;
  readonly steering: boolean;
  /** Files going with the request about the box. */
  readonly files: Attachments;
  /** A request to offer while the box has none yet, such as the sample guide's. */
  readonly suggestion?: string | undefined;
  /**
   * Send the request about the box, asking for `versions` of it, with the reference files
   * attached; rejects when it could not go.
   */
  readonly onSend: (
    body: string,
    versions: number,
    attachments: ReadonlyArray<string>,
    delivery: Delivery,
  ) => Promise<SentTo>;
}

interface BoxPromptProps {
  ask: BoxAsk;
  open: boolean;
  onClose: () => void;
  /** The drawn box, which the request box sits beside. */
  anchor: Element | null;
  side: "left" | "right";
}

/**
 * Say what should change in a box right where it was drawn. Closing it keeps the text for the next box.
 */
export function BoxPrompt({ ask, open, onClose, anchor, side }: BoxPromptProps) {
  const [body, setBody] = useSessionField("boxMessage");
  const [sending, setSending] = useSessionField("sendingBox");
  const [versions, setVersions] = useSessionField("boxVersions");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const openFiles = useRef<() => void>(null);
  const text = body.trim();
  const t = useMessages();
  const mode = useFollowUp();
  const live = ask.steering && !typingFeedbackCommand(body);
  const primary = live ? mode : "steer";
  const sendLabel = live ? `${t.composer.delivery[primary]} (Enter)` : t.boxPrompt.send;
  const { files } = ask;
  // A file still uploading would be left out of the request.
  const ready = text !== "" && !sending && files.uploading === 0;

  const voice = useDictation({
    inputRef,
    agent: ask.agent,
    body,
    onBody: setBody,
    enabled: open && anchor !== null && !sending,
  });

  function send(delivery: Delivery) {
    if (!ready || voice.locked) return;

    voice.cancel();
    setSending(true);

    ask
      .onSend(
        text,
        versions,
        attachedReferences(ask.item, files.paths).map((reference) => reference.path),
        delivery,
      )
      .then((sentTo) => {
        if (sentTo === "kept") return;

        setBody((current) => (current === body ? "" : current));

        if (sentTo === "item") {
          // Versions cost a run each, so the next request is a single edit unless asked again.
          setVersions((current) => (current === versions ? 1 : current));
          files.clear();
        }
      }, sendFailed)
      .finally(() => setSending(false));
  }

  return (
    <Popover
      open={open && anchor !== null}
      onOpenChange={(next, details) => {
        // A drag on the frame captures the pointer, so its click lands on the frame: moving or
        // resizing the box keeps this open, as does any other press on the frame.
        if (
          details.reason === "outside-press" &&
          details.event.target instanceof Node &&
          anchor?.parentElement?.contains(details.event.target) === true
        ) {
          details.cancel();

          return;
        }

        if (!next) onClose();
      }}
    >
      <PopoverContent
        anchor={anchor}
        side={side}
        align="start"
        sideOffset={8}
        className="w-[26rem]"
        tight
        initialFocus={inputRef}
        finalFocus={false}
      >
        <Dropzone paste label={t.attachments.drop.box} openRef={openFiles} onFiles={files.add}>
          <div className="flex flex-col gap-2">
            <AttachmentChips item={ask.item} files={files} />
            {ask.suggestion === undefined || text !== "" ? null : (
              <Button
                variant="soft"
                pill
                size="xs"
                className="max-w-full self-start"
                onClick={() => {
                  setBody(ask.suggestion ?? "");
                  inputRef.current?.focus();
                }}
              >
                <span className="truncate">{ask.suggestion}</span>
              </Button>
            )}
            <InputGroup>
              <InputGroupTextarea
                ref={inputRef}
                value={body}
                rows={1}
                placeholder={t.composer.placeholder.box}
                aria-label={t.boxPrompt.label}
                readOnly={voice.locked}
                onChange={(event) => {
                  voice.cancel();
                  setBody(event.target.value);
                }}
                onKeyDown={sendEditOnEnter(primary, send)}
              />
              <InputGroupAddon align="block-end">
                <InputGroupButton
                  size="icon-sm"
                  aria-label={t.attachments.attach}
                  onClick={() => openFiles.current?.()}
                >
                  <PaperclipIcon />
                </InputGroupButton>
                <VersionsPicker value={versions} onChange={setVersions} />
                {!voice.locked && live ? (
                  <span className="shrink-0 grow text-xs font-normal whitespace-nowrap">
                    {sendLabel}
                  </span>
                ) : !voice.locked && ask.agent === "queue" ? (
                  <span className="min-w-0 flex-1 truncate text-xs font-normal">
                    {t.boxPrompt.hint.copy}
                  </span>
                ) : (
                  <span className="grow" />
                )}
                <SendTarget statuses={ask.statuses} agent={ask.agent} picks={ask.picks} />
                {voice.controls}
                {voice.locked ? null : (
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
            {typingFeedbackCommand(body) ? <SlashFeedbackHint /> : null}
          </div>
        </Dropzone>
      </PopoverContent>
    </Popover>
  );
}
