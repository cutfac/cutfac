import { Option } from "effect";
import {
  AppWindowIcon,
  FileIcon,
  FilmIcon,
  FolderIcon,
  GlobeIcon,
  SparklesIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";

import { MaterialCard } from "@/components/brief/material-add";
import { useFirstReading } from "@/components/first-ideas";
import { ImportAgentField, useImportAgent } from "@/components/import-agent";
import { ErrorAlert, ListSkeleton, Section } from "@/components/page";
import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { cn, safeHttpUrl } from "@/lib/utils";

import {
  api,
  fileUrl,
  type AgentChoice,
  type Learned,
  type LearnedKind,
  type LearnedList,
} from "../../api.ts";
import { useLive, type Live } from "../../hooks.ts";
import { useLocale, useMessages } from "../../i18n/index.ts";
import { LiveState } from "../../lib/live.ts";
import { agentLabel } from "../../lib/models.ts";
import { errorText } from "../../lib/notify.ts";

const KIND_ICONS: Record<LearnedKind, LucideIcon> = {
  page: GlobeIcon,
  app: AppWindowIcon,
  video: FilmIcon,
  folder: FolderIcon,
  file: FileIcon,
};

/**
 * What the agent read: add a source, see each one with what the agent kept from it, and have the
 * agent read the new ones now rather than before the next video.
 */
export function MaterialSection({
  learned,
  kept,
}: {
  learned: Live<LearnedList>;
  /** What the agent wrote in about.md for each source, by its id. */
  kept: ReadonlyMap<string, string>;
}) {
  const t = useMessages();
  const { reading, reload } = useFirstReading();
  const { state, data, setData } = learned;
  const unread = data?.learned.filter((entry) => entry.unread).length ?? 0;

  return (
    <Section
      title={t.learn.materials}
      description={t.learn.materialsBody}
      body="open"
      action={<ReadNow unread={unread} reading={reading} onStarted={reload} />}
    >
      <MaterialCard onLearned={learned.reload}>
        {LiveState.$is("Failed")(state) ? (
          <div className="px-3 pb-3">
            <ErrorAlert title={t.learn.loadError} message={state.error} />
          </div>
        ) : data === undefined ? (
          <div className="px-3 pb-3">
            <ListSkeleton rows={2} />
          </div>
        ) : data.learned.length === 0 ? (
          <p className="border-t px-4 py-4 text-sm text-muted-foreground">{t.learn.emptyBody}</p>
        ) : (
          <ul>
            {data.learned.map((entry) => (
              <SourceRow
                key={entry.id}
                entry={entry}
                kept={kept.get(entry.id) ?? ""}
                reading={reading}
                onForgot={setData}
              />
            ))}
          </ul>
        )}
      </MaterialCard>
    </Section>
  );
}

/** Starts the agent on the sources it hasn't read; while it reads, says so. */
function ReadNow({
  unread,
  reading,
  onStarted,
}: {
  unread: number;
  reading: boolean;
  onStarted: () => void;
}) {
  const t = useMessages();
  const { data: ws, state, reload } = useLive("workspace", api.workspace);

  if (reading)
    return (
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Spinner className="size-3.5" />
        {t.learn.agentReading}
      </span>
    );

  if (unread === 0) return null;

  if (LiveState.$is("Failed")(state)) return <RetryReading retry={reload} />;

  if (ws === undefined) return <Spinner aria-label={t.imports.checking} />;

  return (
    <ReadAction
      key={ws.root}
      preferred={ws.config.agent.default}
      unread={unread}
      onStarted={onStarted}
    />
  );
}

function RetryReading({ retry }: { retry: () => void }) {
  const t = useMessages();

  return (
    <div className="flex max-w-56 flex-col items-end gap-1 text-right">
      <span role="alert" className="text-xs text-muted-foreground">
        {t.imports.checkFailed}
      </span>
      <Button type="button" size="sm" variant="outline" onClick={retry}>
        {t.imports.retry}
      </Button>
    </div>
  );
}

function ReadAction({
  preferred,
  unread,
  onStarted,
}: {
  preferred: AgentChoice;
  unread: number;
  onStarted: () => void;
}) {
  const t = useMessages();
  const locale = useLocale();
  const choice = useImportAgent(preferred);
  const { agent, loading, available } = choice;
  const [starting, setStarting] = useState(false);

  if (choice.failed) return <RetryReading retry={choice.retry} />;

  function start() {
    if (starting || Option.isNone(agent)) return;
    setStarting(true);
    api
      .startImport({ kind: "learn", agent: agent.value, locale })
      .then(onStarted)
      .catch((cause) => toast.error(`${t.learn.readFailed}: ${errorText(cause)}`))
      .finally(() => setStarting(false));
  }

  const confirm = (
    <Button
      size="sm"
      disabled={starting || Option.isNone(agent)}
      title={
        loading
          ? t.imports.checking
          : available.length === 0
            ? t.learn.noAgent
            : t.learn.readNowHint(unread)
      }
      onClick={start}
    >
      {starting || loading ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <SparklesIcon data-icon="inline-start" />
      )}
      {Option.isSome(agent) ? t.learn.readWith(agentLabel(agent.value)) : t.learn.readNow}
    </Button>
  );

  if (loading || !choice.antigravity || (preferred !== "antigravity" && Option.isSome(agent)))
    return confirm;

  return (
    <Popover>
      <PopoverTrigger render={<Button size="sm" />}>
        <SparklesIcon data-icon="inline-start" />
        {t.learn.readNow}…
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <PopoverHeader>
          <PopoverTitle>{t.learn.readNow}</PopoverTitle>
          <PopoverDescription>{t.learn.readNowHint(unread)}</PopoverDescription>
        </PopoverHeader>
        <ImportAgentField choice={choice} disabled={starting} />
        {available.length > 0 ? confirm : null}
      </PopoverContent>
    </Popover>
  );
}

/** A source, with what the agent kept from it under its line. */
function SourceRow({
  entry,
  kept,
  reading,
  onForgot,
}: {
  entry: Learned;
  kept: string;
  reading: boolean;
  onForgot: (rest: LearnedList) => void;
}) {
  const t = useMessages();
  const { doc, dir } = entry;
  const image = doc.images[0];

  return (
    <li className="group/row flex flex-col gap-2 border-t py-3 pr-2 pl-4">
      <div className="flex items-center gap-3">
        <SourceThumb entry={entry} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{doc.title}</span>
          <span className="truncate text-xs text-muted-foreground">
            {t.learn.kinds[doc.kind]} · <SourceText entry={entry} />
          </span>
        </span>
        {entry.unread ? (
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            {reading ? (
              <Spinner className="size-3" />
            ) : (
              <span className="size-1.5 rounded-full bg-brand" />
            )}
            {reading ? t.learn.readingOne : t.learn.unread}
          </span>
        ) : null}
        <ForgetButton entry={entry} onForgot={onForgot} />
      </div>
      <SelectionArea className="flex flex-col gap-3 pr-2 pl-12">
        {doc.video ? (
          // Saved clips come without caption tracks.
          // oxlint-disable-next-line jsx-a11y/media-has-caption
          <video
            src={fileUrl(`${dir}/${doc.video}`)}
            poster={image ? fileUrl(`${dir}/${image}`) : undefined}
            preload="metadata"
            className="max-h-72 w-full rounded-xl bg-muted object-contain"
            controls
            playsInline
          />
        ) : null}
        {entry.unread ? (
          <p className="text-sm text-muted-foreground">
            {reading ? t.learn.readingBody : t.learn.unreadBody}
          </p>
        ) : kept === "" ? (
          <p className="text-sm text-muted-foreground">{t.learn.nothingKept}</p>
        ) : (
          <KeptNotes text={kept} />
        )}
      </SelectionArea>
    </li>
  );
}

/** What the agent kept from a source, folded to its first lines when it runs long. */
function KeptNotes({ text }: { text: string }) {
  const t = useMessages();
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const shown = box.current;

    if (shown) setLong(shown.scrollHeight > shown.clientHeight);
  }, [text]);

  return (
    <div className="flex flex-col items-start gap-1">
      <div
        ref={box}
        className={cn(
          "typeset typeset-docs text-sm",
          !open && "max-h-40 overflow-hidden",
          !open && long && "mask-b-from-60%",
        )}
      >
        <Markdown remarkPlugins={[remarkGfm]} skipHtml>
          {text}
        </Markdown>
      </div>
      {long ? (
        <Button variant="link" size="sm" className="-ml-2.5" onClick={() => setOpen(!open)}>
          {open ? t.learn.showLess : t.learn.showMore}
        </Button>
      ) : null}
    </div>
  );
}

function SourceThumb({ entry }: { entry: Learned }) {
  const { doc, dir } = entry;
  const picture = doc.icon ?? doc.images[0];
  const Icon = KIND_ICONS[doc.kind];

  if (picture !== undefined)
    return (
      <img
        src={fileUrl(`${dir}/${picture}`)}
        alt=""
        loading="lazy"
        className="size-9 shrink-0 rounded-lg bg-muted object-cover ring-1 ring-foreground/5"
      />
    );

  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
      <Icon className="size-4" />
    </span>
  );
}

/** Where a source came from, short: a link without its scheme, a path, or an upload. */
function SourceText({ entry }: { entry: Learned }) {
  const t = useMessages();
  const source = entry.doc.source;

  if (source === undefined) return <>{t.learn.uploaded}</>;

  if ("path" in source) return <span className="font-mono">{source.path}</span>;

  const short = source.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  const url = safeHttpUrl(source.url);

  if (Option.isNone(url)) return <>{short}</>;

  return (
    <a
      href={url.value}
      target="_blank"
      rel="noreferrer noopener"
      title={t.learn.open}
      className="underline-offset-4 hover:text-foreground hover:underline"
    >
      {short}
    </a>
  );
}

function ForgetButton({
  entry,
  onForgot,
}: {
  entry: Learned;
  onForgot: (rest: LearnedList) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const t = useMessages();

  function forget() {
    setBusy(true);
    setFailure(undefined);
    api
      .forgetLearned(entry.id)
      .then(onForgot)
      .catch((cause) => setFailure(`${t.learn.forgetError}: ${errorText(cause)}`))
      .finally(() => setBusy(false));
  }

  return (
    <Popover>
      {/* Out of the way until the row is pointed at, as a list's row actions are. */}
      <span className="opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-data-popup-open:opacity-100">
        <PopoverTrigger
          render={<Button variant="ghost" size="icon-sm" aria-label={t.learn.forget} />}
        >
          <Trash2Icon />
        </PopoverTrigger>
      </span>
      <PopoverContent align="end" className="w-72">
        <PopoverHeader>
          <PopoverTitle>{t.learn.forgetTitle(entry.doc.title)}</PopoverTitle>
          <PopoverDescription>{t.learn.forgetBody}</PopoverDescription>
        </PopoverHeader>
        <Button variant="destructive" size="sm" disabled={busy} onClick={forget}>
          {busy ? <Spinner data-icon="inline-start" /> : null}
          {t.learn.forget}
        </Button>
        <FieldError className="select-text">{failure}</FieldError>
      </PopoverContent>
    </Popover>
  );
}
