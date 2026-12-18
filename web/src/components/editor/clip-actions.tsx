import {
  CheckIcon,
  ChevronDownIcon,
  CropIcon,
  GaugeIcon,
  ReplaceIcon,
  ScissorsIcon,
  Trash2Icon,
  Volume2Icon,
} from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";

import type { ClipCommand } from "../../../../src/core/clipCommands.ts";
import {
  frameAt,
  secondsAt,
  timeline,
  totalFrames,
  type FrameRange,
} from "../../../../src/core/composition.ts";
import { useLive } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import { framesOf, replacementInfo } from "../../lib/clip-edit.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { LiveState } from "../../lib/live.ts";
import { usePlayer } from "../../lib/player.ts";
import { keepFocus } from "./hint.tsx";
import type { ClipEditing } from "./use-clip-editing.ts";

export function SplitButton({ clips }: { clips: ClipEditing }) {
  const { player } = useEditorSession();
  const t = useMessages().render;

  const film = clips.doc?.film;

  const cuts = useMemo(
    () => (film ? new Set(timeline(film).map((s) => s.from)) : undefined),
    [film],
  );

  const canSplit = usePlayer(player, (state) => {
    if (!state.duration || state.time <= 0 || state.time >= state.duration) return false;

    if (!film) return true;
    const at = frameAt(film.fps, state.time);

    return !cuts?.has(at);
  });

  return (
    <Button
      variant="soft"
      size="xs"
      title={t.splitAtPlayhead}
      aria-label={t.splitAtPlayhead}
      disabled={!clips.canEdit || !canSplit}
      onMouseDown={keepFocus}
      onClick={() => {
        const time = player.getState().time;
        clips.apply((current) => ({ kind: "split", at: frameAt(current.fps, time) }));
      }}
    >
      <ScissorsIcon data-icon="inline-start" />
      {t.split}
    </Button>
  );
}

type ApplyRange = (make: (range: FrameRange) => ClipCommand) => void;

function ChangeMenu({
  label,
  values,
  unit,
  current,
  onPick,
  disabled,
  type,
}: {
  label: string;
  values: readonly number[];
  unit: string;
  current: number | undefined;
  onPick: (value: number) => void;
  disabled: boolean;
  type: "speed" | "volume";
}) {
  const Icon = type === "speed" ? GaugeIcon : Volume2Icon;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="xs" disabled={disabled} aria-label={label} title={label} />
        }
      >
        <Icon data-icon="inline-start" />
        <span className="hidden @[27rem]:inline">{label}</span>
        {current === undefined ? null : (
          <span className="tabular-nums">
            {current}
            {unit}
          </span>
        )}
        <ChevronDownIcon data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {values.map((v) => (
          <DropdownMenuItem key={v} disabled={v === current} onClick={() => onPick(v)}>
            {v}
            {unit}
            {v === current ? <CheckIcon className="ml-auto" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Replacement({ clips }: { clips: ClipEditing }) {
  const t = useMessages().render;
  const { player } = useEditorSession();
  const [target] = useSessionField("target");
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState("");
  const [offset, setOffset] = useState("0");
  const [audio, setAudio] = useState(true);
  const [layers, setLayers] = useState(true);
  const selected = clips.sources.find((s) => s.path === path) ?? clips.sources[0];
  const seconds = Number(offset);
  const id = clips.doc?.id ?? clips.file?.id;
  const src = open && selected?.path;

  const info = useLive(
    JSON.stringify(["replacement", id, src]),
    () => (id && src ? replacementInfo(id, src) : Promise.resolve(null)),
    undefined,
    id,
  );

  const duration = (target.end ?? 0) - (target.start ?? 0);
  const tooShort = info.data && seconds + duration > info.data.duration + 0.00001;

  return (
    <Popover
      open={open}
      onOpenChange={(show) => {
        if (show) player.pause();
        setOpen(show);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="xs"
            disabled={!clips.canEdit}
            title={t.replace}
            aria-label={t.replace}
          />
        }
      >
        <ReplaceIcon data-icon="inline-start" />
        <span className="hidden @[20rem]:inline">{t.replace}</span>
      </PopoverTrigger>
      <PopoverContent align="start">
        <PopoverTitle>{t.replaceRange}</PopoverTitle>
        {!selected ? (
          <p className="text-xs text-muted-foreground">{t.noVideo}</p>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();

              if (!Number.isFinite(seconds) || seconds < 0 || !info.data || tooShort) return;
              const { stamp } = info.data;
              clips.apply((film) => {
                const range = framesOf(film, target);

                if (!range) throw new Error(t.lostSelection);

                return {
                  kind: "replace",
                  range,
                  src: selected.path,
                  stamp,
                  offset: Math.floor((seconds * film.fps.num) / film.fps.den + 1e-7),
                  keepAudio: audio,
                  keepLayers: layers,
                };
              });
              setOpen(false);
            }}
          >
            <div className="max-h-36 space-y-1 overflow-y-auto">
              {clips.sources.map((s) => (
                <Button
                  key={s.path}
                  type="button"
                  size="sm"
                  variant={selected.path === s.path ? "secondary" : "ghost"}
                  onClick={() => setPath(s.path)}
                  title={s.path}
                  aria-pressed={selected.path === s.path}
                  className="flex w-full justify-start"
                >
                  <span className="truncate">{s.name}</span>
                  {selected.path === s.path ? <CheckIcon className="ml-auto" /> : null}
                </Button>
              ))}
            </div>
            <label className="flex items-center justify-between text-xs">
              {t.startOffset}
              <Input
                className="w-24"
                type="number"
                min="0"
                max="86400"
                step="any"
                required
                value={offset}
                onChange={(e) => setOffset(e.currentTarget.value)}
              />
            </label>
            <label className="flex items-center justify-between text-xs">
              {t.keepClipAudio}
              <Switch checked={audio} onCheckedChange={setAudio} aria-label={t.keepClipAudio} />
            </label>
            <label className="flex items-center justify-between text-xs">
              {t.keepLayers}
              <Switch checked={layers} onCheckedChange={setLayers} aria-label={t.keepLayers} />
            </label>
            {tooShort || LiveState.$is("Failed")(info.state) ? (
              <p role="alert" className="text-xs text-destructive">
                {tooShort ? t.shortReplacement : t.badReplacement}
              </p>
            ) : null}
            <Button size="sm" type="submit" disabled={!clips.canEdit || !info.data || !!tooShort}>
              {t.applyReplacement}
            </Button>
          </form>
        )}
      </PopoverContent>
    </Popover>
  );
}

function common(values: readonly number[]) {
  return values.every((v) => v === values[0]) ? values[0] : undefined;
}

export function RangeActions({ clips }: { clips: ClipEditing }) {
  const { target } = clips;
  const t = useMessages().render;
  const { player } = useEditorSession();
  const duration = usePlayer(player, (s) => s.duration);

  if (target.start === undefined || target.end === undefined || (!clips.doc && !clips.file))
    return null;
  const film = clips.display?.film;
  const range = film && framesOf(film, target);

  if (film && !range) return null;

  const all =
    range && film
      ? range.from === 0 && range.until >= totalFrames(film)
      : target.start === 0 && target.end >= duration;

  const selected =
    film && range
      ? timeline(film)
          .filter((s) => s.until > range.from && s.from < range.until)
          .map((s) => s.scene)
      : [];

  const speeds = selected.map((s) =>
    s.clip ? (s.clip.until - s.clip.from) / s.frames : (s.video?.speed ?? 1),
  );

  const speed = common(speeds.map((v) => Math.round(v * 100) / 100));

  const gains = selected.flatMap((s) => {
    const track = s.clipAudio ?? s.video;

    return track ? [Math.round((track.volume ?? 1) * 100)] : [];
  });

  const apply: ApplyRange = (make) =>
    clips.apply((current) => {
      const selection = framesOf(current, target);

      if (!selection) throw new Error(t.lostSelection);

      return make(selection);
    });

  const length =
    range && film ? secondsAt(film.fps, range.until - range.from) : target.end - target.start;

  return (
    <fieldset
      aria-label={t.editRange}
      className="@container flex min-w-0 items-center gap-0.5 rounded-2xl bg-foreground/4 p-1"
    >
      <span className="mr-auto hidden px-2 text-xs font-medium text-muted-foreground tabular-nums @[24rem]:inline">
        {t.clipDuration(+length.toFixed(2))}
      </span>
      <Replacement clips={clips} />
      <ChangeMenu
        label={t.speed}
        type="speed"
        values={[0.5, 0.75, 1, 1.25, 1.5, 2]}
        unit="×"
        current={film ? speed : 1}
        disabled={!clips.canEdit}
        onPick={(rate) => apply((r) => ({ kind: "speed", range: r, rate }))}
      />
      <ChangeMenu
        label={t.volume}
        type="volume"
        values={[0, 25, 50, 75, 100]}
        unit="%"
        current={film ? common(gains) : 100}
        disabled={!clips.canEdit || (!!film && !gains.length)}
        onPick={(v) => apply((r) => ({ kind: "volume", range: r, level: v / 100 }))}
      />
      <span className="mx-1 h-3 w-px shrink-0 bg-border" />
      <Button
        variant="ghost"
        size="xs"
        title={t.trimRange}
        aria-label={t.trimRange}
        disabled={!clips.canEdit || all}
        onMouseDown={keepFocus}
        onClick={() => apply((r) => ({ kind: "trim", range: r }))}
      >
        <CropIcon data-icon="inline-start" />
        <span className="hidden @[32rem]:inline">{t.trimRange}</span>
      </Button>
      <Button
        variant="ghost"
        size="xs"
        title={t.deleteRange}
        aria-label={t.deleteRange}
        disabled={!clips.canEdit || all}
        onMouseDown={keepFocus}
        onClick={() => apply((r) => ({ kind: "delete", range: r }))}
      >
        <Trash2Icon data-icon="inline-start" />
        <span className="hidden @[33rem]:inline">{t.deleteRange}</span>
      </Button>
    </fieldset>
  );
}
