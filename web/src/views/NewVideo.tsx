import { Option } from "effect";
import {
  ArrowLeftIcon,
  PlugZapIcon,
  XIcon,
  LightbulbIcon,
  LinkIcon,
  ClapperboardIcon,
  FileTextIcon,
  FilmIcon,
  SparklesIcon,
  ArrowUpRightIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { sendSlashFeedback } from "@/components/feedback-dialog";
import { FirstIdeaChips, type PickedIdea } from "@/components/first-ideas";
import { AgentStep } from "@/components/onboarding/agent-step";
import { InTitleBar } from "@/components/title-bar";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Dropzone, type DroppedFile } from "@/components/ui/dropzone";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

import { planningOnly, type CreativeRequest } from "../../../src/core/creative.ts";
import { api, type AgentChoice, type EditInput, type Media, type Upload } from "../api.ts";
import { HeldChips, useHeldFiles } from "../components/editor/attachments.tsx";
import { ComposerBox } from "../components/editor/composer-box.tsx";
import { editInput, postRequest, preferredAgent } from "../components/editor/composer.tsx";
import { type CutfacOnboarding, desktop } from "../desktop.ts";
import { href, publishAgentStatuses, useAgentStatuses, useModelPicks } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";
import { initialStage } from "../lib/creative.ts";
import { feedbackCommand } from "../lib/feedback.ts";
import { draftTitle, heldDraft, takeDrafts } from "../lib/newVideo.ts";
import { sendFailed } from "../lib/notify.ts";
import { NO_TARGET } from "../lib/target.ts";

/**
 * A video not made yet: the editor as it is before its first version, with the footage and files
 * the user adds held here. The first request makes the video, uploads what was held, and opens it,
 * so a video exists, counts, and shows in the sidebar from the moment work on it starts.
 */
export function NewVideo({ defaultAgent }: { defaultAgent: AgentChoice | undefined }) {
  const t = useMessages();
  const statuses = useAgentStatuses();
  const { chosen, picks, pick } = useModelPicks(statuses);
  const agent = chosen ?? preferredAgent(defaultAgent, statuses);
  const [body, setBody] = useState(heldDraft);
  const [picked, setPicked] = useState<PickedIdea>();
  const [versions, setVersions] = useState(1);
  const [footage, setFootage] = useState<File>();
  const [sending, setSending] = useState(false);
  const files = useHeldFiles();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const text = body.trim();
  const c = t.creative;
  const [mode, setMode] = useState<"auto" | "ideas" | "outline" | "board" | "direct">("auto");
  const mediaPicker = useRef<() => void>(null);
  const noAgent = desktop && statuses && !statuses.some((s) => s.installed);
  const attached = files.uploads.length > 0 || !!footage;

  const planningInput =
    mode === "auto"
      ? versions === 1 && (!text || initialStage(text) === "ideas")
      : mode !== "direct";

  const prompts = {
    auto: c.auto,
    ideas: c.ideasInput,
    outline: c.outlineInput,
    board: c.boardInput,
    direct: footage ? t.composer.placeholder.whole : t.composer.placeholder.new,
  };

  const labels = {
    ideas: c.reference,
    outline: c.fromIdea,
    board: c.fromScript,
    direct: footage ? c.footage : c.immediate,
  };

  const defaults = {
    auto: c.fromFiles,
    ideas: c.fromFiles,
    outline: c.ideaFile,
    board: c.scriptFile,
    direct: "",
  };

  function choose(next: typeof mode) {
    setMode(next);
    inputRef.current?.focus();
  }

  function drop(dropped: readonly DroppedFile[]) {
    const file = dropped[0]?.file;

    if (
      file &&
      dropped.length === 1 &&
      /^(video|image)\//.test(file.type) &&
      mode !== "ideas" &&
      mode !== "outline" &&
      mode !== "board"
    ) {
      setFootage(file);
      choose("direct");
    } else {
      files.add(dropped);

      if (mode === "auto") choose("ideas");
    }
  }

  useEffect(() => takeDrafts(setBody), []);

  async function send(inspire = false) {
    const kind = inspire || (!text && attached && mode === "auto") ? "ideas" : mode;
    const message = text || (inspire && !attached ? c.suggest : attached ? defaults[kind] : "");

    if (!message || sending) return;

    const creative: CreativeRequest | undefined =
      kind === "direct" || text.startsWith("/") || (kind === "auto" && versions > 1)
        ? undefined
        : { kind: kind === "auto" ? initialStage(text) : kind };

    const planning = planningOnly(creative);
    setSending(true);

    try {
      const feedback = feedbackCommand(text);

      // `/feedback` is for the people who make Cutfac, so it makes no video.
      if (Option.isSome(feedback)) {
        if (await sendSlashFeedback(feedback.value, agent)) setBody("");

        return;
      }

      const title = picked?.prompt === text ? Option.some(picked.title) : draftTitle(text);
      const fallback = planning ? t.story.title : t.newItem.untitled;

      await start({
        title: Option.getOrElse(title, () => fallback),
        footage,
        uploads: files.uploads,
        request: (media, attachments) => ({
          ...(creative && {
            creative: Option.isNone(title) ? { ...creative, placeholder: fallback } : creative,
          }),
          ...editInput(
            message,
            agent,
            picks[agent],
            planning ? undefined : media,
            NO_TARGET,
            planning ? 1 : versions,
            attachments,
          ),
        }),
      });
    } catch (cause) {
      sendFailed(cause);
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <InTitleBar>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <a href={href("board")} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            <ArrowLeftIcon data-icon="inline-start" />
            {t.nav.board}
          </a>
          <h1 className="min-w-0 truncate text-sm font-medium">{t.newItem.untitled}</h1>
        </div>
      </InTitleBar>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="mx-auto my-auto flex w-full max-w-3xl flex-col gap-4 px-5 py-8">
          {noAgent && desktop ? (
            <AgentPrompt onboarding={desktop.onboarding} onAgent={pick} />
          ) : null}
          {footage ? (
            <div className="flex h-56 min-h-0">
              <Footage
                file={footage}
                onRemove={() => {
                  setFootage(undefined);
                  setMode("auto");
                }}
              />
            </div>
          ) : (
            <header className="mb-2 grid justify-items-center gap-2 text-center">
              <ClapperboardIcon className="mb-2 size-9 text-brand" />
              <h2 className="text-2xl font-semibold tracking-tight">{c.heading}</h2>
              <p className="text-sm text-muted-foreground">{c.intro}</p>
            </header>
          )}
          <div className="rounded-3xl border bg-card shadow-sm">
            {mode !== "auto" && (
              <div className="flex items-center gap-1 px-4 pt-3 text-xs font-medium">
                {labels[mode]}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={c.removeMode}
                  onClick={() => choose("auto")}
                >
                  <XIcon />
                </Button>
              </div>
            )}
            <ComposerBox
              scope="new"
              ideas={false}
              planning={planningInput}
              target={NO_TARGET}
              onClearTarget={() => undefined}
              body={body}
              onBody={setBody}
              onIdea={(idea) => {
                setBody(idea.prompt);
                setPicked(idea);
              }}
              placeholder={prompts[mode]}
              chips={files.entries.length === 0 ? null : <HeldChips files={files} />}
              onFiles={files.add}
              ready={(!!text || (attached && mode !== "direct")) && !sending}
              sending={sending}
              onSend={() => void send()}
              onStop={Option.none()}
              versions={versions}
              onVersions={setVersions}
              statuses={statuses}
              agent={agent}
              picks={picks}
              onPick={pick}
              inputRef={inputRef}
            />
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              variant={!text && !attached && !footage && mode === "auto" ? "default" : "secondary"}
              disabled={sending || Option.isSome(feedbackCommand(text))}
              onClick={() => void send(true)}
            >
              <LightbulbIcon />
              {c.inspire}
            </Button>
            <Button
              variant="outline"
              aria-pressed={mode === "ideas"}
              onClick={() => choose("ideas")}
            >
              <LinkIcon />
              {c.reference}
            </Button>
            <Button
              variant="outline"
              aria-pressed={mode === "outline"}
              onClick={() => choose("outline")}
            >
              <SparklesIcon />
              {c.fromIdea}
            </Button>
            <Button
              variant="outline"
              aria-pressed={mode === "board"}
              onClick={() => choose("board")}
            >
              <FileTextIcon />
              {c.fromScript}
            </Button>
            {!footage && (
              <Button
                variant="outline"
                aria-pressed={mode === "direct"}
                onClick={() => choose("direct")}
              >
                <ArrowUpRightIcon />
                {c.immediate}
              </Button>
            )}
          </div>
          {!footage && (
            <Dropzone
              label={t.attachments.drop.media}
              openRef={mediaPicker}
              accept="video/*,image/*"
              onFiles={drop}
            >
              <div className="flex flex-wrap items-center justify-center gap-2 rounded-2xl border border-dashed p-4">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    choose("direct");
                    mediaPicker.current?.();
                  }}
                >
                  <FilmIcon />
                  {c.footage}
                </Button>
                <span className="text-xs text-muted-foreground">{c.fileHelp}</span>
              </div>
            </Dropzone>
          )}
          <div className="flex justify-center">
            <FirstIdeaChips
              fallback={[]}
              onPick={(idea) => {
                setBody(idea.prompt);
                setPicked(idea);
                choose("outline");
              }}
            />
          </div>
          <p className="text-center text-xs text-muted-foreground">{c.oneItem}</p>
        </div>
      </div>
    </>
  );
}

function AgentPrompt({
  onboarding,
  onAgent,
}: {
  onboarding: CutfacOnboarding;
  onAgent: (agent: AgentChoice) => void;
}) {
  const t = useMessages().onboarding.agent;
  const [open, setOpen] = useState(false);

  const change = (next: boolean) => {
    setOpen(next);

    if (!next) void api.agents().then(publishAgentStatuses, sendFailed);
  };

  return (
    <Empty className="my-auto select-none">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PlugZapIcon />
        </EmptyMedia>
        <EmptyTitle>{t.draftTitle}</EmptyTitle>
        <EmptyDescription className="break-keep">{t.draftBody}</EmptyDescription>
      </EmptyHeader>
      <Dialog open={open} onOpenChange={change}>
        <DialogTrigger render={<Button variant="outline" size="sm" />}>{t.setup}</DialogTrigger>
        <DialogContent
          aria-label={t.title}
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        >
          <AgentStep
            onboarding={onboarding}
            onDone={(agent) => {
              if (agent !== undefined) onAgent(agent);
              change(false);
            }}
          />
        </DialogContent>
      </Dialog>
    </Empty>
  );
}

interface FirstRequest {
  title: string;
  footage: File | undefined;
  /** The files attached to the request, kept as the video's references. */
  uploads: ReadonlyArray<Upload>;
  /** The first request, about the footage once it is the video's media, with the files' paths. */
  request: (media: Media | undefined, attachments: ReadonlyArray<string>) => EditInput;
}

/**
 * Make the video, put in what was held, send the first request, and open it in place of this page.
 * Once the video is made it opens whatever fails after, with the request to send again there.
 */
async function start({ title, footage, uploads, request }: FirstRequest) {
  const made = await api.createItem({ title });

  try {
    const item = footage === undefined ? made : await api.uploadMedia(made.id, footage);

    const { added } =
      uploads.length === 0 ? { added: [] } : await api.uploadReferences(item.id, uploads);

    await postRequest(item, request(item.media[0], added));
  } catch (cause) {
    sendFailed(cause);
  }

  location.replace(href("item", made.id));
}

/** The footage the video starts from, shown as it is until the video is made. */
function Footage({ file, onRemove }: { file: File; onRemove: () => void }) {
  const t = useMessages();
  const shown = useRef<HTMLImageElement & HTMLVideoElement>(null);
  const image = file.type.startsWith("image/");

  // The file stays on this Mac until the video is made, so it shows from a URL of its own.
  useEffect(() => {
    const url = URL.createObjectURL(file);

    if (shown.current !== null) shown.current.src = url;

    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div className="relative flex min-h-0 flex-1 items-center justify-center">
      {image ? (
        <img ref={shown} alt="" className="max-h-full max-w-full rounded-2xl object-contain" />
      ) : (
        <video
          ref={shown}
          controls
          muted
          className="max-h-full max-w-full rounded-2xl bg-black object-contain"
        />
      )}
      <Button
        variant="secondary"
        size="icon-sm"
        className="absolute top-2 right-2"
        aria-label={t.attachments.detach(file.name)}
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </div>
  );
}
