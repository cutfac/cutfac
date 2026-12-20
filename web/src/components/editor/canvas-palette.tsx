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
import { useCanvasWindow } from "./canvas-window.tsx";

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
