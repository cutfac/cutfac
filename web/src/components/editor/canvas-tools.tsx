import type { Rect } from "@xyflow/react";
import {
  ChevronDownIcon,
  FileIcon,
  FilmIcon,
  FolderIcon,
  HandIcon,
  ImageIcon,
  ListIcon,
  MousePointer2Icon,
  PaletteIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  SquareIcon,
  StickyNoteIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";

import { useMessages } from "../../i18n/index.ts";
import { openPalette } from "../../lib/app-commands.ts";
import {
  canvasPaletteHost,
  useCanvasCommands,
  type CanvasCommand,
} from "../../lib/canvas-commands.ts";
import { MOD_KEY } from "../../lib/edit-commands.ts";
import type { Beat } from "../../lib/storyboard.ts";
import { requestTitleEdit } from "./canvas-title-edit.ts";
import { useDeriveFilmRow } from "./film-row-button.tsx";
import { usePlanning } from "./planning-context.ts";
import { CanvasMenuContent } from "./planning-version-menu.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";
import { useCanvasZoom, ZoomMenu } from "./story-navigation.tsx";
import { StoryVoice, useStoryVoice } from "./story-voice.tsx";
import type { useCanvasAdd } from "./use-canvas-add.ts";
import { useCanvasShortcuts } from "./use-canvas-shortcuts.ts";

interface Props {
  add: ReturnType<typeof useCanvasAdd>;
  bounds: Rect;
  beats: readonly Beat[];
  valid: boolean;
  blocked: boolean;
  locked: boolean;
  layoutLocked: boolean;
  pan: boolean;
  onSpacePan: (held: boolean) => void;
  styleFrames: () => void;
  openLocal: () => void;
}

function Tool({
  command,
  pressed,
  title,
}: {
  command: CanvasCommand;
  pressed?: boolean;
  title: string;
}) {
  const Icon = command.icon;

  return (
    <Button
      size="sm"
      variant={pressed ? "secondary" : "ghost"}
      aria-pressed={pressed}
      aria-label={command.label}
      title={title}
      disabled={command.disabled}
      onClick={command.run}
    >
      {Icon && <Icon data-icon="inline-start" />}
      <span className="@max-2xl/tools:sr-only">{command.label}</span>
      <kbd aria-hidden className="text-xs text-muted-foreground @max-3xl/tools:hidden">
        {command.keys}
      </kbd>
    </Button>
  );
}

export function CanvasTools({
  add,
  bounds,
  beats,
  valid,
  blocked,
  locked,
  layoutLocked,
  pan,
  onSpacePan,
  styleFrames,
  openLocal,
}: Props) {
  const { story, canvas, canvasTools: t, canvasCommands } = useMessages();
  const { item } = usePlanning()!;
  const { state, dispatch } = useStoryInteraction();
  const { index, ends } = state.context;
  const previewing = ends.length > 0;
  const submitting = state.matches("submitting");
  const playing = state.matches({ ready: "playing" });
  const voice = useStoryVoice(playing ? beats[index]?.shot : undefined, index);
  const film = useDeriveFilmRow(item);
  const zoom = useCanvasZoom(bounds, previewing);

  const select: CanvasCommand = {
    id: "selectTool",
    group: "view",
    label: t.select,
    keys: "V",
    icon: MousePointer2Icon,
    disabled: submitting || previewing,
    run: () => dispatch({ type: "cancel" }),
  };

  const hand: CanvasCommand = {
    id: "panTool",
    group: "view",
    label: t.pan,
    keys: "H",
    icon: HandIcon,
    disabled: submitting || previewing,
    run: () => dispatch({ type: "pan" }),
  };

  const note: CanvasCommand = {
    id: "note",
    group: "add",
    label: canvas.note,
    keys: "N",
    icon: StickyNoteIcon,
    disabled: layoutLocked,
    run: add.addNote,
  };

  const references = add.references.map((reference) => ({
    id: `reference:${reference.path}`,
    group: "add" as const,
    label: `${canvas.reference}: ${reference.name}`,
    name: reference.name,
    icon: reference.dir ? FolderIcon : reference.kind === "image" ? ImageIcon : FileIcon,
    disabled: layoutLocked,
    run: () => add.addReference(reference.path),
  }));

  const play: CanvasCommand = {
    id: "play",
    group: "view",
    label: story.play,
    icon: PlayIcon,
    disabled: previewing || !valid || blocked,
    run: () => dispatch({ type: "play", ends: beats.map((beat) => beat.end) }),
  };

  useCanvasShortcuts({ select, pan: hand, note, ...zoom }, openLocal, onSpacePan);
  useCanvasCommands("canvas", [
    note,
    ...references,
    {
      id: "filmRow",
      group: "add",
      label: canvas.filmRow,
      icon: FilmIcon,
      disabled: film.disabled || previewing,
      run: () => void film.deriveRow(),
    },
    {
      id: "colorFrames",
      group: "make",
      label: story.color,
      icon: PaletteIcon,
      disabled: locked || !valid,
      run: styleFrames,
    },
    {
      id: "voice",
      group: "view",
      label: voice.enabled ? t.voiceOff : t.voiceOn,
      icon: voice.enabled ? VolumeXIcon : Volume2Icon,
      disabled: voice.disabled,
      run: voice.toggle,
    },
    {
      id: "script",
      group: "view",
      label: story.all,
      icon: ListIcon,
      disabled: locked,
      run: () => dispatch({ type: "script" }),
    },
    play,
    ...Object.values(zoom),
    select,
    hand,
    {
      id: "renameTitle",
      group: "make",
      label: canvas.rename,
      icon: PencilIcon,
      disabled: locked,
      run: requestTitleEdit,
    },
  ]);

  if (previewing) {
    const disabled = submitting || state.matches({ ready: "asking" });

    return (
      <div className="absolute right-4 bottom-4 flex items-center gap-1">
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled}
          onClick={() => dispatch({ type: playing ? "pause" : "resume" })}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
          {playing ? story.pause : story.resume}
        </Button>
        <StoryVoice {...voice} />
        <Button size="sm" variant="outline" disabled={disabled} onClick={select.run}>
          <SquareIcon />
          {story.stop}
        </Button>
      </div>
    );
  }

  return (
    <div className="@container/tools pointer-events-none absolute inset-x-3 bottom-4 z-10 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
      <div className="pointer-events-auto justify-self-start rounded-2xl bg-popover shadow-sm">
        <ZoomMenu actions={zoom} />
      </div>
      <fieldset
        aria-label={canvasCommands.title}
        className="pointer-events-auto flex items-center gap-0.5 rounded-2xl bg-popover p-1 text-muted-foreground shadow-md ring-1 ring-foreground/10"
      >
        <Tool command={select} pressed={!pan} title={`${story.select} (${select.keys})`} />
        <Tool command={hand} pressed={pan} title={`${story.pan} (${hand.keys} · Space)`} />
        <span className="mx-1 h-4 w-px bg-border" />
        <Tool command={note} title={`${canvas.note} (${note.keys})`} />
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={layoutLocked}
            title={canvas.references}
            aria-label={canvas.references}
            render={<Button size="sm" variant="ghost" />}
          >
            <ImageIcon data-icon="inline-start" />
            <span className="@max-2xl/tools:sr-only">{canvas.references}</span>
            <ChevronDownIcon data-icon="inline-end" className="size-3 @max-sm/tools:hidden" />
          </DropdownMenuTrigger>
          <CanvasMenuContent>
            {references.length === 0 ? (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">{canvas.noReferences}</p>
            ) : (
              references.map(({ id, icon: Icon, name, run }) => (
                <DropdownMenuItem key={id} onClick={run}>
                  <Icon />
                  <span className="truncate">{name}</span>
                </DropdownMenuItem>
              ))
            )}
          </CanvasMenuContent>
        </DropdownMenu>
        <span className="inline-flex" title={film.title}>
          <Button
            size="sm"
            variant="ghost"
            disabled={film.disabled}
            aria-label={canvas.filmRow}
            onClick={() => void film.deriveRow()}
          >
            {film.spinner ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <FilmIcon data-icon="inline-start" />
            )}
            <span className="@max-2xl/tools:sr-only">{t.newRow}</span>
          </Button>
        </span>
        <span className="mx-1 h-4 w-px bg-border" />
        <Button
          size="sm"
          variant="ghost"
          title={`${canvasCommands.title} (${MOD_KEY}K)`}
          aria-label={canvasCommands.title}
          onClick={() => (canvasPaletteHost()?.view === window ? openPalette() : openLocal())}
        >
          {MOD_KEY}K
        </Button>
      </fieldset>
      <div className="pointer-events-auto justify-self-end rounded-2xl bg-popover shadow-sm">
        <Button
          size="icon-sm"
          variant="quiet"
          aria-label={story.play}
          title={`${story.play} · ${story.preview}`}
          disabled={play.disabled}
          onClick={play.run}
        >
          <PlayIcon />
        </Button>
      </div>
    </div>
  );
}
