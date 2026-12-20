import { Option } from "effect";
import {
  ChevronDownIcon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
  Volume2Icon,
  VolumeXIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Toggle } from "@/components/ui/toggle";

import { useMessages } from "../../i18n/index.ts";
import { useSessionField } from "../../lib/editor-session.ts";
import { usePlayer, type Player } from "../../lib/player.ts";
import { readStored, writeStored } from "../../lib/storage.ts";
import { enteredRange, hasRange, isEmptyTarget, type Target } from "../../lib/target.ts";
import { formatTime, formatEdge } from "../../lib/time.ts";
import { focusWindow } from "../../lib/timeline-window.ts";
import { Hint, keepFocus } from "./hint.tsx";

/** Set once the user has pointed at a part, after which the hint on how to stays away. */
const POINTED_KEY = "cutfac.editor.pointed";

interface TransportProps {
  duration: number;
  player: Player;
  target: Target;
  fps: number;
  onRange: (from: number, to?: number) => void;
  loop: boolean;
  onLoop: (loop: boolean) => void;
}

/**
 * Play, mute, and loop the selection; I and O mark the selection at the playhead from the keyboard.
 * The selection itself shows in the composer, where it goes with the request.
 */
export function Transport({
  duration,
  fps,
  player,
  target,
  loop,
  onLoop,
  onRange,
}: TransportProps) {
  const paused = usePlayer(player, (state) => state.paused);
  const muted = usePlayer(player, (state) => state.muted);
  const empty = isEmptyTarget(target);
  const [zoom, setZoom] = useSessionField("zoom");
  const [pointed, setPointed] = useState(() => readStored(POINTED_KEY) !== null);
  const t = useMessages();

  if (!empty && !pointed) setPointed(true);

  useEffect(() => {
    if (pointed) writeStored(POINTED_KEY, "1");
  }, [pointed]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Hint label={paused ? t.transport.play : t.transport.pause} keys="Space">
        <Button
          variant="secondary"
          size="icon"
          aria-label={paused ? t.transport.play : t.transport.pause}
          onMouseDown={keepFocus}
          onClick={() => player.toggle()}
        >
          {paused ? <PlayIcon /> : <PauseIcon />}
        </Button>
      </Hint>
      <SelectTime duration={duration} fps={fps} player={player} target={target} onRange={onRange} />
      <div className="mx-1 h-5 w-px bg-border" />
      <Hint label={muted ? t.transport.unmute : t.transport.mute} keys="M">
        <Toggle
          size="sm"
          variant="outline"
          aria-label={t.transport.mute}
          pressed={muted}
          onMouseDown={keepFocus}
          onPressedChange={() => player.toggleMute()}
        >
          {muted ? <VolumeXIcon /> : <Volume2Icon />}
        </Toggle>
      </Hint>
      <Hint label={t.transport.loopHint} keys="L">
        <Toggle
          size="sm"
          variant="outline"
          aria-label={t.transport.loop}
          pressed={loop}
          disabled={!hasRange(target) || target.end === undefined}
          onMouseDown={keepFocus}
          onPressedChange={onLoop}
        >
          <RepeatIcon />
        </Toggle>
      </Hint>
      {zoom || (duration > 1.5 && (!empty || duration >= 12)) ? (
        <Hint label={zoom ? t.transport.zoomOut : t.transport.zoom}>
          <Button
            variant={zoom ? "soft" : "ghost"}
            size="icon-sm"
            aria-label={zoom ? t.transport.zoomOut : t.transport.zoom}
            onMouseDown={keepFocus}
            onClick={() =>
              setZoom(zoom ? undefined : focusWindow(player.getState().time, duration, target))
            }
          >
            {zoom ? <ZoomOutIcon /> : <ZoomInIcon />}
          </Button>
        </Hint>
      ) : null}
      {zoom ? (
        <span className="text-xs text-muted-foreground tabular-nums">
          {formatEdge(zoom.start)}–{formatEdge(zoom.end)}
        </span>
      ) : null}
      {!zoom && empty && !pointed ? (
        <p
          title={t.transport.hint}
          className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground"
        >
          {t.transport.hint}
        </p>
      ) : null}
    </div>
  );
}

function SelectTime({
  duration,
  fps,
  player,
  target,
  onRange,
}: Omit<TransportProps, "loop" | "onLoop">) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [edit] = useSessionField("caption");
  const [media] = useSessionField("media");
  const t = useMessages().transport;
  const selecting = edit && (!media || media === edit.base.film.output) ? edit : undefined;
  const range = open ? enteredRange(start, end, duration, fps) : Option.none();

  const outside =
    selecting &&
    Option.isSome(range) &&
    (range.value.end === undefined ||
      (selecting.scope &&
        (Math.round(range.value.start * fps) < selecting.scope.from ||
          Math.round(range.value.end * fps) > selecting.scope.until)));

  const invalid = Option.isNone(range) || outside;

  return (
    <Popover
      open={open}
      onOpenChange={(show) => {
        if (show) {
          player.pause();
          setStart(formatEdge(target.start ?? player.getState().time));
          setEnd(target.end === undefined ? "" : formatEdge(target.end));
        }

        setOpen(show);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            disabled={!duration || selecting?.pending}
            title={t.selectTime}
            aria-label={t.selectTime}
          />
        }
      >
        <span className="text-xs text-muted-foreground">{t.selectTime}</span>
        <Clock player={player} duration={duration} />
        <ChevronDownIcon className="size-3 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" side="top">
        <PopoverHeader>
          <PopoverTitle>{t.selectTime}</PopoverTitle>
          <PopoverDescription>{t.timeHint}</PopoverDescription>
        </PopoverHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();

            if (Option.isNone(range) || outside) return;
            const { start: from, end: until } = range.value;
            onRange(from, until);
            player.seek(from);
            setOpen(false);
          }}
        >
          <div className="grid grid-cols-2 gap-2 tabular-nums">
            <label className="space-y-1 text-xs">
              {t.startTime}
              <Input
                value={start}
                placeholder="0:12"
                onFocus={(e) => e.target.select()}
                onChange={(e) => setStart(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs">
              {t.endTime}
              <Input
                value={end}
                placeholder="0:15"
                onFocus={(e) => e.target.select()}
                onChange={(e) => setEnd(e.target.value)}
              />
            </label>
          </div>
          {invalid && (
            <span role="alert" className="text-xs text-destructive">
              {outside ? t.outsideCaption : t.invalidTime}
            </span>
          )}
          <Button type="submit" disabled={!!invalid}>
            {end.trim() ? t.selectRange : t.seekTime}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** Its own component, so only the numbers re-render while the video plays. */
function Clock({ player, duration }: { player: Player; duration: number }) {
  const time = usePlayer(player, (state) =>
    state.paused ? state.time : Math.round(state.time * 10) / 10,
  );

  return (
    <span className="text-sm text-muted-foreground tabular-nums">
      <span className="inline-grid text-right text-foreground">
        <span className="invisible col-start-1 row-start-1" aria-hidden="true">
          {formatTime(duration)}00
        </span>
        <span className="col-start-1 row-start-1">{formatEdge(time)}</span>
      </span>{" "}
      / {formatTime(duration)}
    </span>
  );
}
