import { CommandItem, CommandShortcut } from "@/components/ui/command";

import type { CanvasCommand, CanvasCommandGroup } from "../../lib/canvas-commands.ts";

// Making last, so ⌘K then Enter never starts a run.
export const GROUPS: readonly CanvasCommandGroup[] = ["add", "view", "window", "make"];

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
