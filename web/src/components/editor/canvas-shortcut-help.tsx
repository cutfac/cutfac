import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";

import { useMessages } from "../../i18n/index.ts";
import type { CanvasCommand } from "../../lib/canvas-commands.ts";
import { APPLE, EDIT_KEYS, MOD_KEY, SHIFT_KEY } from "../../lib/edit-commands.ts";
import { useCanvasWindow } from "./canvas-window.tsx";

interface Props {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  tools: readonly CanvasCommand[];
}

type Row = readonly [string, string];

export function CanvasShortcutHelp({ open, onOpenChange, tools }: Props) {
  const view = useCanvasWindow();
  const { canvasFigures: f, story, canvasTools, canvasCommands, nav } = useMessages();

  const groups: readonly { title: string; rows: readonly Row[]; hint?: string }[] = [
    {
      title: f.drawing,
      hint: f.numpad,
      rows: [
        ...tools.map(({ label, keys }): Row => [label, keys ?? ""]),
        [f.toolLock, "Q"],
        [f.snapping, APPLE ? "⌥S" : "Alt+S"],
        [f.stroke, "S"],
        [f.fill, "G"],
      ],
    },
    {
      title: f.editing,
      hint: f.shiftDelete,
      rows: [
        [f.editText, "Enter"],
        [f.commitText, `${MOD_KEY}Enter · Esc`],
        [f.cancel, "Esc"],
        [f.nudge, `←↑↓→ · ${SHIFT_KEY}←↑↓→`],
        [f.duplicate, `${MOD_KEY}D`],
        [f.copy, `${MOD_KEY}C`],
        [f.cut, `${MOD_KEY}X`],
        [f.paste, `${MOD_KEY}V`],
        [f.selectAll, `${MOD_KEY}A`],
        [f.delete, "Delete · Backspace"],
        [f.undo, EDIT_KEYS.undo],
        [f.redo, APPLE ? EDIT_KEYS.redo : `${EDIT_KEYS.redo} · ${MOD_KEY}${SHIFT_KEY}Z`],
      ],
    },
    {
      title: canvasCommands.groups.view,
      rows: [
        [story.fit, `${SHIFT_KEY}1`],
        [canvasTools.fitSelection, `${SHIFT_KEY}2`],
        [canvasTools.zoom, "+ · −"],
        ["100%", `${SHIFT_KEY}0`],
      ],
    },
    {
      title: canvasCommands.canvas,
      rows: [
        [canvasCommands.title, `${MOD_KEY}K`],
        [nav.toggle, `${MOD_KEY}B`],
        [f.help, "?"],
      ],
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        container={view.document.body}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
      >
        <DialogTitle>{f.help}</DialogTitle>
        <div className="grid gap-x-10 gap-y-5 sm:grid-cols-2">
          {groups.map(({ title, rows, hint }) => (
            <section key={title}>
              <h3 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h3>
              <dl>
                {rows.map(([label, keys]) => (
                  <div key={label} className="flex items-center justify-between gap-3 py-1">
                    <dt>{label}</dt>
                    <dd>
                      <Kbd>{keys}</Kbd>
                    </dd>
                  </div>
                ))}
              </dl>
              {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
