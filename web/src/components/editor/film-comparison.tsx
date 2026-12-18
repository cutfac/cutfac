import { Option } from "effect";
import { CheckIcon, LayersIcon, Undo2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogClose,
  DialogFooter,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import { LiveComposition, secondsAt, totalFrames } from "../../../../src/core/composition.ts";
import type { ItemDetail, Feedback, Variant } from "../../api.ts";
import { q, request } from "../../api/client.ts";
import { useMessages } from "../../i18n/index.ts";
import { Player } from "../../lib/player.ts";
import { ORIGINAL, versionInUse } from "../../lib/requests.ts";
import { playWindows } from "../../lib/side-by-side.ts";
import { targetOf, describeTarget, anchorOf } from "../../lib/target.ts";
import { formatTime } from "../../lib/time.ts";
import { CompositionCanvas } from "./composition.tsx";
import { HearButton, PlayTogether } from "./side-by-side.tsx";
import type { ChooseVersion } from "./version-switcher.tsx";

interface Choice {
  revision: string;
  label: string;
  key: string;
  take: Variant | typeof ORIGINAL;
}

interface Props {
  item: ItemDetail;
  feedback: Feedback;
  onOpen: () => void;
  onChoose: ChooseVersion;
  onApprove?: () => void;
}

export function FilmComparison(props: Props) {
  const { feedback, onOpen, onApprove } = props;
  const t = useMessages();
  const versions = onApprove === undefined;
  const before = feedback.context?.beforeRevision;
  const after = feedback.context?.afterRevision;
  const choices: Choice[] = [];

  if (before)
    choices.push({
      key: ORIGINAL,
      label: versions ? t.versions.original : t.compare.before,
      revision: before,
      take: ORIGINAL,
    });

  if (versions) {
    for (const take of feedback.variants?.saved ?? []) {
      if (take.revision)
        choices.push({ key: take.id, label: take.label, revision: take.revision, take });
    }
  } else if (after)
    choices.push({ key: "after", label: t.compare.after, revision: after, take: ORIGINAL });

  if (!choices.length || (!versions && !after)) return null;
  const where = describeTarget(targetOf(feedback), t.target.boxAt);

  return (
    <Dialog
      onOpenChange={(opened) => {
        if (opened) onOpen();
      }}
    >
      <DialogTrigger render={<Button variant={versions ? "ghost" : "soft"} pill size="xs" />}>
        {versions ? (
          <>
            <LayersIcon data-icon="inline-start" />
            {t.versions.sideBySide}
          </>
        ) : (
          t.compare.open
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>{versions ? t.versions.title : t.compare.title}</DialogTitle>
          <DialogDescription>
            {feedback.body}
            {where && ` · ${where}`}
          </DialogDescription>
        </DialogHeader>
        <Panes {...props} choices={choices} />
      </DialogContent>
    </Dialog>
  );
}

const columns = [
  "sm:grid-cols-1",
  "sm:grid-cols-2",
  "sm:grid-cols-3",
  "sm:grid-cols-4",
  "sm:grid-cols-5",
];

function Panes({ item, choices, feedback, onChoose, onApprove }: Props & { choices: Choice[] }) {
  const t = useMessages();
  const [playing, setPlaying] = useState(true);
  const [audible, setAudible] = useState(choices.length > 1 ? 1 : 0);
  const [docs, setDocs] = useState<LiveComposition[]>();
  const [error, setError] = useState(false);
  const [players] = useState(() => choices.map(() => new Player()));
  const target = targetOf(feedback);
  const { start, end } = target;
  const from = anchorOf(target) ?? 0;
  const [revisions] = useState(() => choices.map((choice) => choice.revision));
  const original = choices[0]?.key === ORIGINAL ? 0 : undefined;

  useEffect(() => {
    const abort = new AbortController();
    void Promise.all(
      revisions.map((revision) =>
        request(
          LiveComposition,
          "/api/item/composition" + q(item.id) + "&revision=" + encodeURIComponent(revision),
          { signal: abort.signal },
        ),
      ),
    ).then(
      (value) => {
        if (!abort.signal.aborted) setDocs(value);
      },
      () => {
        if (!abort.signal.aborted) setError(true);
      },
    );

    return () => abort.abort();
  }, [revisions, item.id]);

  useEffect(() => {
    if (!docs) return;

    const ranges = playWindows(
      { start: start ?? from, ...(end !== undefined && { end }) },
      docs.map(({ film }) => secondsAt(film.fps, totalFrames(film))),
      original,
    );

    for (const [i, player] of players.entries()) {
      const range = ranges[i];

      if (!range) continue;
      player.setLoop(range);
      player.seek(range.start);
    }

    return () => {
      for (const player of players) player.pause();
    };
  }, [players, docs, from, start, end, original]);

  useEffect(() => {
    if (!docs) return;

    for (const [i, player] of players.entries()) {
      const state = player.getState();

      if (state.muted === (audible === i)) player.toggleMute();

      if (playing && state.paused) player.play();

      if (!playing && !state.paused) player.pause();
    }
  }, [docs, players, playing, audible]);

  if (error) return <p role="alert">{t.render.assetError}</p>;

  if (!docs)
    return (
      <div className="grid min-h-40 place-items-center">
        <Spinner />
      </div>
    );
  const held = versionInUse(feedback);

  const playbackLabel =
    start !== undefined && end !== undefined
      ? t.compare.loopTogether(`${formatTime(start)}–${formatTime(end)}`)
      : t.versions.playAll(formatTime(from));

  return (
    <>
      <div className={cn("grid grid-cols-2 gap-3", columns[choices.length - 1])}>
        {choices.map(({ take, label, key }, i) => {
          const doc = docs[i];
          const player = players[i];

          if (!doc || !player) return null;
          const selected = Option.contains(held, key);

          return (
            <figure key={key} className="flex min-w-0 flex-col gap-2">
              <figcaption className="flex items-center justify-between gap-2 text-xs font-medium">
                <span className="truncate">{label}</span>
                <HearButton heard={audible === i} onHear={() => setAudible(i)} />
              </figcaption>
              <div
                className={cn(
                  "relative mx-auto aspect-(--ratio) w-[min(100%,55vh*var(--ratio))] overflow-hidden rounded-2xl bg-muted",
                  selected && "ring-2 ring-brand",
                )}
                style={{ "--ratio": doc.film.width / doc.film.height }}
              >
                <CompositionCanvas
                  budget={Math.floor((48 * 1024 * 1024) / choices.length)}
                  doc={{ ...doc, id: item.id, dir: item.dir }}
                  player={player}
                />
              </div>
              {!onApprove &&
                (selected ? (
                  <Button variant="soft" size="sm" disabled>
                    <CheckIcon data-icon="inline-start" />
                    {t.versions.inUse}
                  </Button>
                ) : (
                  <DialogClose
                    render={<Button variant="outline" size="sm" />}
                    onClick={() => void onChoose(take)}
                  >
                    {t.versions.use}
                  </DialogClose>
                ))}
            </figure>
          );
        })}
      </div>
      <DialogFooter>
        <PlayTogether
          playing={playing}
          label={playbackLabel}
          onToggle={() => setPlaying((value) => !value)}
        />
        {onApprove && feedback.decision === undefined && (
          <>
            <DialogClose
              render={<Button variant="outline" />}
              onClick={() => void onChoose(ORIGINAL)}
            >
              <Undo2Icon data-icon="inline-start" />
              {t.compare.restore}
            </DialogClose>
            <DialogClose render={<Button />} onClick={onApprove}>
              <CheckIcon data-icon="inline-start" />
              {t.compare.keep}
            </DialogClose>
          </>
        )}
      </DialogFooter>
    </>
  );
}
