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
import { PointerDropTarget } from "@/components/item-pointer-provider";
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

import { api, type AgentChoice, type ItemPointer } from "../api.ts";
import { HeldChips, useHeldFiles } from "../components/editor/attachments.tsx";
import { ComposerBox } from "../components/editor/composer-box.tsx";
import { preferredAgent } from "../components/editor/composer.tsx";
import { PointerChips } from "../components/editor/pointer-chips.tsx";
import { type CutfacOnboarding, desktop } from "../desktop.ts";
import { href, publishAgentStatuses, useAgentStatuses, useModelPicks } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";
import { initialStage } from "../lib/creative.ts";
import { feedbackCommand } from "../lib/feedback.ts";
import type { PointerInput } from "../lib/item-pointer.ts";
import { draftTitle, heldDraft, takeDrafts, type NewVideoDraft } from "../lib/newVideo.ts";
import { sendFailed } from "../lib/notify.ts";
import { addPointers } from "../lib/pointer-draft.ts";
import { routeOf } from "../lib/route.ts";
import { NO_TARGET } from "../lib/target.ts";
import { firstAsk, startVideo, type StartMode } from "./new-video-start.ts";

/**
 * A video not made yet: the editor as it is before its first version, with the footage and files
 * the user adds held here. The first request makes the video, uploads what was held, and opens it,
 * so a video exists, counts, and shows in the sidebar from the moment work on it starts.
 */
export function NewVideo({ defaultAgent }: { defaultAgent: AgentChoice | undefined }) {
  const [draft, setDraft] = useState(0);
  const made = useRef(false);

  // A made video opens in place of this page. When New video is asked for again before it opens,
  // the route stays here, so a fresh draft starts rather than the page waiting on what went.
  useEffect(() => {
    const reopened = () => {
      if (!made.current || routeOf(location.hash)[0] !== "new") return;

      made.current = false;
      setDraft((count) => count + 1);
    };

    addEventListener("hashchange", reopened);

    return () => removeEventListener("hashchange", reopened);
  }, []);

  return (
    <NewVideoDraft
      key={draft}
      defaultAgent={defaultAgent}
      onMade={() => {
        made.current = true;
      }}
    />
  );
}

function NewVideoDraft({
  defaultAgent,
  onMade,
}: {
  defaultAgent: AgentChoice | undefined;
  onMade: () => void;
}) {
  const t = useMessages();
  const statuses = useAgentStatuses();
  const { chosen, picks, pick } = useModelPicks(statuses);
  const agent = chosen ?? preferredAgent(defaultAgent, statuses);
  const [body, setBody] = useState(() => heldDraft().body ?? "");

  const [pointers, setPointers] = useState<ReadonlyArray<ItemPointer>>(
    () => heldDraft().pointers ?? [],
  );

  const [picked, setPicked] = useState<PickedIdea>();
  const [versions, setVersions] = useState(1);
  const [footage, setFootage] = useState<File>();
  const [sending, setSending] = useState(false);
  const files = useHeldFiles();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const text = body.trim();
  const c = t.creative;
  const [mode, setMode] = useState<StartMode>("auto");
  const mediaPicker = useRef<() => void>(null);
  const noAgent = desktop && statuses && !statuses.some((s) => s.installed);
  const attached = files.uploads.length > 0 || !!footage || pointers.length > 0;

  const attach = (added: ReadonlyArray<ItemPointer>) =>
    setPointers((current) => addPointers(current, added));

  const pointerInput: PointerInput = {
    pointers,
    onAdd: (pointer) => attach([pointer]),
    onRemove: (id) => setPointers((current) => current.filter(({ item }) => item.id !== id)),
  };

  const heldFiles = files.entries.length === 0 ? null : <HeldChips files={files} />;

  // Once the video is being made, its first request is set: the videos it takes show, fixed.
  const sentPointers = sending && pointers.length > 0 ? <PointerChips pointers={pointers} /> : null;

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

  useEffect(() => {
    // While the video is being made, what is handed over waits for the next New video.
    if (sending) return;

    const take = ({ body: held, pointers: added }: NewVideoDraft) => {
      if (held !== undefined) setBody(held);

      if (added) setPointers((current) => addPointers(current, added));
    };

    take(heldDraft());

    return takeDrafts(take);
  }, [sending]);

  async function send(inspire = false) {
    const plan = firstAsk({ text, mode, versions, inspire, attached }, c);

    if (Option.isNone(plan) || sending) return;

    setSending(true);

    try {
      const feedback = feedbackCommand(text);

      // `/feedback` is for the people who make Cutfac, so it makes no video.
      if (Option.isSome(feedback)) {
        if (await sendSlashFeedback(feedback.value, agent)) setBody("");
      } else {
        await startVideo({
          plan: plan.value,
          title: picked?.prompt === text ? Option.some(picked.title) : draftTitle(text),
          fallback: plan.value.planning ? t.story.title : t.newItem.untitled,
          agent,
          settings: picks[agent],
          versions,
          footage,
          uploads: files.uploads,
          pointers,
        });

        // The video opens in place of this page, which takes nothing more until it goes.
        onMade();

        return;
      }
    } catch (cause) {
      sendFailed(cause);
    }

    setSending(false);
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

      <PointerDropTarget
        label={c.startFromVideo}
        onPointerDrop={(pointer) => attach([pointer])}
        disabled={sending}
        className="flex min-h-0 flex-1 flex-col"
      >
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
                chips={
                  heldFiles || sentPointers ? (
                    <>
                      {heldFiles}
                      {sentPointers}
                    </>
                  ) : null
                }
                pointerInput={sending ? undefined : pointerInput}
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
                variant={
                  !text && !attached && !footage && mode === "auto" ? "default" : "secondary"
                }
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
      </PointerDropTarget>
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
