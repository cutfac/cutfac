import type { Rect } from "@xyflow/react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  CircleIcon,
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
  SlashIcon,
  SquareIcon,
  StickyNoteIcon,
  TypeIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";

import type { PlanningCanvas } from "../../../../src/core/planningCanvas.ts";
import { useMessages } from "../../i18n/index.ts";
import { openPalette } from "../../lib/app-commands.ts";
import {
  canvasPaletteHost,
  useCanvasCommands,
  type CanvasCommand,
} from "../../lib/canvas-commands.ts";
import { MOD_KEY } from "../../lib/edit-commands.ts";
import type { Beat, StoryTarget } from "../../lib/storyboard.ts";
import { figureSelection } from "./canvas-data.ts";
import { useFigureActions } from "./canvas-palette.tsx";
import { CanvasShortcutHelp } from "./canvas-shortcut-help.tsx";
import { requestTitleEdit } from "./canvas-title-edit.ts";
import { drawLock } from "./figures/draw-lock.ts";
import { figureTools, useFigureTools, type DrawTool } from "./figures/figure-tools.ts";
import { StylePanel } from "./figures/style-panel.tsx";
import { useDeriveFilmRow } from "./film-row-button.tsx";
import { usePlanning } from "./planning-context.ts";
import { CanvasMenuContent } from "./planning-version-menu.tsx";
import { useStoryInteraction } from "./story-interaction.tsx";
import { useCanvasZoom, ZoomMenu } from "./story-navigation.tsx";
import { StoryVoice, useStoryVoice } from "./story-voice.tsx";
import type { useCanvasAdd } from "./use-canvas-add.ts";
import { focusCanvasPane, useCanvasShortcuts, useFigureCommands } from "./use-canvas-shortcuts.ts";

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
  label = true,
  reason,
}: {
  command: CanvasCommand;
  pressed?: boolean;
  label?: boolean;
  reason?: string | undefined;
}) {
  const Icon = command.icon;

  const button = (
    <Button
      size="icon-sm"
      className={label ? "@7xl/tools:w-auto" : undefined}
      variant={pressed ? "secondary" : "ghost"}
      aria-pressed={pressed}
      aria-label={command.label}
      title={reason === undefined ? `${command.label} (${command.keys})` : undefined}
      disabled={command.disabled}
      onClick={(event) => {
        if (event.detail) focusCanvasPane(event.currentTarget.ownerDocument);
        command.run();
      }}
    >
      <span className="inline-flex items-center gap-1 @7xl/tools:mx-2">
        {Icon && <Icon />}
        {label && <span className="@max-7xl/tools:sr-only">{command.label}</span>}
      </span>
    </Button>
  );

  // A disabled button gets no pointer events, so the wrapper carries the reason.
  return reason === undefined ? (
    button
  ) : (
    <span className="inline-flex" title={reason}>
      {button}
    </span>
  );
}

function showStylePanel(
  figureCount: number,
  canvas: PlanningCanvas,
  selection: StoryTarget | undefined,
  items: readonly string[],
): boolean {
  return figureCount > 0 && figureSelection(canvas, selection, items);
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
  const { story, canvas, canvasTools: t, canvasCommands, canvasFigures: f } = useMessages();
  const { item, canvas: board } = usePlanning()!;
  const { state, dispatch } = useStoryInteraction();
  const { tool, locked: toolLocked, gesture } = useFigureTools();
  const [help, setHelp] = useState(false);
  const { index, ends } = state.context;
  const previewing = ends.length > 0;
  const submitting = state.matches("submitting");
  const playing = state.matches({ ready: "playing" });
  const voice = useStoryVoice(playing ? beats[index]?.shot : undefined, index);
  const film = useDeriveFilmRow(item);
  const zoom = useCanvasZoom(bounds, previewing);
  const edit = useFigureCommands(locked, layoutLocked);
  const disabled = submitting || previewing || gesture;
  const comparing = state.matches({ ready: "comparing" });
  const lock = drawLock({ previewing, comparing, layoutLocked, pan });

  const styleVisible = showStylePanel(
    edit.figures.length,
    board,
    state.context.selection,
    state.context.items,
  );

  const actions = useFigureActions(
    edit,
    () => setHelp(true),
    disabled,
    !disabled && !layoutLocked && !!board.items.length,
    styleVisible,
  );

  function choose(next: DrawTool | undefined) {
    onSpacePan(false);
    figureTools.set({ tool: next });

    if (pan || next === undefined) dispatch({ type: "cancel" });
  }

  function draw(
    id: DrawTool,
    keys: string,
    icon: NonNullable<CanvasCommand["icon"]>,
  ): CanvasCommand {
    return {
      id,
      group: "add",
      label: f.tools[id],
      keys,
      icon,
      disabled: disabled || (layoutLocked && !pan),
      run: () => choose(id),
    };
  }

  const drawTools = {
    rect: draw("rect", "R · 2", SquareIcon),
    ellipse: draw("ellipse", "O · 4", CircleIcon),
    arrow: draw("arrow", "A · 5", ArrowUpRightIcon),
    line: draw("line", "L · 6", SlashIcon),
    text: draw("text", "T · 8", TypeIcon),
  };

  const select: CanvasCommand = {
    id: "selectTool",
    group: "view",
    label: f.tools.select,
    keys: "V · 1",
    icon: MousePointer2Icon,
    disabled,
    run: () => choose(undefined),
  };

  const hand: CanvasCommand = {
    id: "panTool",
    group: "view",
    label: f.tools.hand,
    keys: "H · Space",
    icon: HandIcon,
    disabled,
    run: () => {
      figureTools.set({ tool: undefined });
      dispatch({ type: state.matches({ ready: "panning" }) ? "cancel" : "pan" });
    },
  };

  const note: CanvasCommand = {
    id: "note",
    group: "add",
    label: canvas.note,
    keys: "N",
    icon: StickyNoteIcon,
    disabled: layoutLocked,
    run: () => {
      if (!edit.canAdd()) return;
      figureTools.set({ tool: undefined });
      add.addNote();
    },
  };

  const references = add.references.map((reference) => ({
    id: `reference:${reference.path}`,
    group: "add" as const,
    label: `${canvas.reference}: ${reference.name}`,
    name: reference.name,
    icon: reference.dir ? FolderIcon : reference.kind === "image" ? ImageIcon : FileIcon,
    disabled: layoutLocked,
    run: () => {
      if (edit.canAdd()) add.addReference(reference.path);
    },
  }));

  function deriveRow() {
    if (edit.canAdd()) void film.deriveRow();
  }

  const play: CanvasCommand = {
    id: "play",
    group: "view",
    label: story.play,
    icon: PlayIcon,
    disabled: previewing || !valid || blocked,
    run: () => dispatch({ type: "play", ends: beats.map((beat) => beat.end) }),
  };

  const tools = [select, hand, ...Object.values(drawTools), note];
  useCanvasShortcuts(
    { select, pan: hand, note, ...drawTools, ...actions.shortcuts, ...zoom },
    edit,
    openLocal,
    onSpacePan,
  );
  useCanvasCommands("canvas", [
    note,
    ...Object.values(drawTools),
    ...references,
    {
      id: "filmRow",
      group: "add",
      label: canvas.filmRow,
      icon: FilmIcon,
      disabled: film.disabled || previewing,
      run: deriveRow,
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
      disabled: beats.length === 0 || voice.disabled,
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
    ...actions.commands,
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
    const pauseDisabled = submitting || state.matches({ ready: "asking" });

    return (
      <div className="absolute right-4 bottom-4 flex items-center gap-1">
        <CanvasShortcutHelp open={help} onOpenChange={setHelp} tools={tools} />
        <Button
          size="sm"
          variant="secondary"
          disabled={pauseDisabled}
          onClick={() => dispatch({ type: playing ? "pause" : "resume" })}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
          {playing ? story.pause : story.resume}
        </Button>
        <StoryVoice {...voice} />
        <Button size="sm" variant="outline" disabled={pauseDisabled} onClick={select.run}>
          <SquareIcon />
          {story.stop}
        </Button>
      </div>
    );
  }

  return (
    <div
      data-figure-ui
      className="@container/tools pointer-events-none absolute inset-x-3 bottom-4 z-10 grid grid-cols-[1fr_auto_1fr] items-center gap-2 @max-xl/stage:grid-cols-[auto_minmax(0,1fr)_auto]"
    >
      {styleVisible && (
        <StylePanel
          edit={edit}
          space={state.context.selection?.figures === undefined ? "canvas" : "cut"}
          shotNumber={
            state.context.selection?.figures === undefined
              ? undefined
              : state.context.selection.selected[0]
          }
        />
      )}
      <CanvasShortcutHelp open={help} onOpenChange={setHelp} tools={tools} />
      <div className="pointer-events-auto justify-self-start rounded-2xl bg-popover shadow-sm">
        <ZoomMenu actions={zoom} />
      </div>
      <fieldset
        aria-label={canvasCommands.title}
        className="pointer-events-auto flex max-w-full min-w-0 items-center gap-px overflow-x-auto rounded-2xl bg-popover p-1 text-muted-foreground shadow-md ring-1 ring-foreground/10 @max-xl/stage:justify-self-center"
      >
        <Tool command={select} pressed={!pan && !tool} />
        <Tool command={hand} pressed={pan} />
        <span className="mx-0.5 h-4 w-px shrink-0 bg-border" />
        {Object.values(drawTools).map((command) => (
          <Tool
            key={command.id}
            command={command}
            pressed={!pan && tool === command.id}
            reason={command.disabled && lock !== undefined ? f.drawLocked[lock] : undefined}
          />
        ))}
        <span className="mx-0.5 h-4 w-px shrink-0 bg-border" />
        <Tool command={note} />
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={layoutLocked}
            title={canvas.references}
            aria-label={canvas.references}
            render={<Button size="icon-sm" variant="ghost" className="@7xl/tools:w-auto" />}
          >
            <span className="inline-flex items-center gap-1 @7xl/tools:mx-2">
              <ImageIcon />
              <span className="@max-7xl/tools:sr-only">{canvas.references}</span>
              <ChevronDownIcon className="size-3 @max-7xl/tools:hidden" />
            </span>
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
            size="icon-sm"
            className="@7xl/tools:w-auto"
            variant="ghost"
            disabled={film.disabled}
            aria-label={canvas.filmRow}
            onClick={deriveRow}
          >
            <span className="inline-flex items-center gap-1 @7xl/tools:mx-2">
              {film.spinner ? <Spinner /> : <FilmIcon />}
              <span className="@max-7xl/tools:sr-only">{t.newRow}</span>
            </span>
          </Button>
        </span>
        <span className="mx-0.5 h-4 w-px shrink-0 bg-border" />
        <Tool command={actions.shortcuts.lock} pressed={toolLocked} label={false} />
        <span className="mx-0.5 h-4 w-px shrink-0 bg-border" />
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
