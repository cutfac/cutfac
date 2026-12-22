import { Option } from "effect";
import {
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  CopyPlusIcon,
  KeyboardIcon,
  LockIcon,
  LockOpenIcon,
  MagnetIcon,
  Redo2Icon,
  SquareDashedMousePointerIcon,
  TrashIcon,
  Undo2Icon,
} from "lucide-react";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import { useMessages } from "../../i18n/index.ts";
import {
  useCanvasCommandList,
  type CanvasCommand,
  type CanvasCommandGroup,
} from "../../lib/canvas-commands.ts";
import { APPLE, EDIT_KEYS, MOD_KEY } from "../../lib/edit-commands.ts";
import { useCanvasWindow } from "./canvas-window.tsx";
import type { figureCommands, Order } from "./figures/figure-commands.ts";
import { figureTools, useFigureTools } from "./figures/figure-tools.ts";
import { focusStyleRow } from "./figures/style-panel.tsx";
import { usePlanning } from "./planning-context.ts";

function action(
  id: string,
  label: string,
  run: () => void,
  blocked: boolean,
  keys?: string,
  icon?: CanvasCommand["icon"],
): CanvasCommand {
  return {
    id,
    group: "view",
    label,
    run,
    disabled: blocked,
    ...(keys && { keys }),
    ...(icon && { icon }),
  };
}

export function useFigureActions(
  edit: ReturnType<typeof figureCommands>,
  showHelp: () => void,
  disabled: boolean,
  canSelect: boolean,
  canStyle: boolean,
) {
  const t = useMessages().canvasFigures;
  const view = useCanvasWindow();
  const { history } = usePlanning()!;
  const { locked, snapping } = useFigureTools();
  const styleDisabled = edit.disabled || !edit.figures.length;
  const styleKeysDisabled = styleDisabled || !canStyle;
  const fillable = edit.figures.some((item) => item.kind === "rect" || item.kind === "ellipse");

  const shortcuts = {
    undo: action(
      "undo",
      t.undo,
      history.undo,
      disabled || !history.canUndo,
      EDIT_KEYS.undo,
      Undo2Icon,
    ),
    redo: action(
      "redo",
      t.redo,
      history.redo,
      disabled || !history.canRedo,
      EDIT_KEYS.redo,
      Redo2Icon,
    ),
    lock: action(
      "lockTool",
      locked ? t.unlock : t.lock,
      () => figureTools.set({ locked: !locked }),
      disabled,
      "Q",
      locked ? LockIcon : LockOpenIcon,
    ),
    snapping: action(
      "snap",
      snapping ? t.snappingOff : t.snappingOn,
      () => figureTools.set({ snapping: !snapping }),
      disabled,
      APPLE ? "⌥S" : "Alt+S",
      MagnetIcon,
    ),
    help: action("canvasHelp", t.help, showHelp, false, "?", KeyboardIcon),
    stroke: action("stroke", t.stroke, () => focusStyleRow(view, "stroke"), styleKeysDisabled, "S"),
    fill: action(
      "fill",
      t.fill,
      () => focusStyleRow(view, "fill"),
      styleKeysDisabled || !fillable,
      "G",
    ),
    editText: action(
      "editText",
      t.editText,
      () => {
        if (Option.isSome(edit.editing)) figureTools.set({ editing: edit.editing.value });
      },
      Option.isNone(edit.editing),
      "Enter",
    ),
    selectAll: action(
      "selectAll",
      t.selectAll,
      edit.selectAll,
      !canSelect,
      `${MOD_KEY}A`,
      SquareDashedMousePointerIcon,
    ),
    duplicate: action(
      "duplicate",
      t.duplicate,
      () => void edit.duplicate(),
      !edit.canRemove,
      `${MOD_KEY}D`,
      CopyPlusIcon,
    ),
    delete: action("delete", t.delete, edit.remove, !edit.canRemove, "Delete", TrashIcon),
  };

  const order = (key: Order, icon: CanvasCommand["icon"]) =>
    action(key, t[key], () => edit.order(key), styleDisabled, undefined, icon);

  const commands = [
    shortcuts.undo,
    shortcuts.redo,
    shortcuts.lock,
    shortcuts.snapping,
    shortcuts.selectAll,
    shortcuts.duplicate,
    order("bringForward", ArrowUpIcon),
    order("sendBackward", ArrowDownIcon),
    order("bringToFront", ArrowUpToLineIcon),
    order("sendToBack", ArrowDownToLineIcon),
    shortcuts.delete,
    shortcuts.help,
  ];

  return { shortcuts, commands };
}

// Making last, so ⌘K then Enter never starts a run.
const GROUPS: readonly CanvasCommandGroup[] = ["add", "view", "window", "make"];

export function inGroupOrder(commands: readonly CanvasCommand[]): readonly CanvasCommand[] {
  return GROUPS.flatMap((group) => commands.filter((command) => command.group === group));
}

export function CanvasCommandItem({
  command,
  onChoose,
}: {
  command: CanvasCommand;
  onChoose: () => void;
}) {
  const Icon = command.icon;

  return (
    <CommandItem
      value={`canvas-${command.id}`}
      keywords={[command.label, ...(command.keywords ?? [])]}
      disabled={command.disabled ?? false}
      onSelect={() => {
        onChoose();
        command.run();
      }}
    >
      {Icon === undefined ? null : <Icon />}
      <span className="min-w-0 flex-1 truncate">{command.label}</span>
      {command.keys === undefined ? null : <CommandShortcut>{command.keys}</CommandShortcut>}
    </CommandItem>
  );
}

function CanvasCommandGroups({ onChoose }: { onChoose: () => void }) {
  const t = useMessages().canvasCommands;
  const commands = useCanvasCommandList();

  return GROUPS.map((group) => {
    const members = commands.filter((command) => command.group === group);

    return members.length === 0 ? null : (
      <CommandGroup key={group} heading={t.groups[group]}>
        {members.map((command) => (
          <CanvasCommandItem key={command.id} command={command} onChoose={onChoose} />
        ))}
      </CommandGroup>
    );
  });
}

export function CanvasPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const view = useCanvasWindow();
  const t = useMessages();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* CommandDialog can't portal into another window, so the command fills this one's padding. */}
      <DialogContent
        container={view.document.body}
        showCloseButton={false}
        className="top-1/3 translate-y-0"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t.canvasCommands.title}</DialogTitle>
          <DialogDescription>{t.canvasCommands.description}</DialogDescription>
        </DialogHeader>
        <Command className="-m-6 w-auto">
          <CommandInput placeholder={t.canvasCommands.placeholder} />
          <CommandList>
            <CommandEmpty>{t.palette.empty}</CommandEmpty>
            <CanvasCommandGroups onChoose={() => onOpenChange(false)} />
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
