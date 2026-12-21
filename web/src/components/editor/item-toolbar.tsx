import { Option } from "effect";
import { DownloadIcon, HistoryIcon, KeyboardIcon, Redo2Icon, Undo2Icon } from "lucide-react";
import { toast } from "sonner";

import { StatusDot } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

import { api, STATUSES, type ItemDetail, type Status } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import type { LiveFilm } from "../../lib/composition-preview.ts";
import { useDownload } from "../../lib/download.ts";
import { EDIT_KEYS, type EditCommand } from "../../lib/edit-commands.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { filmStore } from "../../lib/film-store.ts";
import { redoable, undoable } from "../../lib/history.ts";
import { saveDetails } from "../../lib/item-details.ts";
import { itemStore } from "../../lib/item-store.ts";
import { agentTitle } from "../../lib/models.ts";
import { sendFailed } from "../../lib/notify.ts";
import type { LiveRun } from "../../lib/run.ts";
import { Hint, keepFocus } from "./hint.tsx";
import { PlanningEntryButton } from "./planning-entry.tsx";
import { CreativeHistory } from "./storyboard.tsx";

/**
 * The item's title bar: what the agent is doing, undo, redo and the version history, exporting
 * the media shown with a warning when it breaks an upload rule, and status.
 */
export function Toolbar({
  item,
  media,
  live,
  running,
  editing,
  locked,
  planning,
  agent,
  asking,
  versions,
  onEdit,
  onVersions,
  onShortcuts,
}: {
  item: ItemDetail;
  /** The media file shown, from the workspace's root, to download; none while there is none. */
  media: string | undefined;
  live: LiveFilm | undefined;
  running: boolean;
  editing: boolean;
  locked: boolean;
  planning: boolean;
  agent: LiveRun["agent"];
  /** What the agent waits on the user for: a tool it asks to use, or its questions. */
  asking: "approval" | "question" | undefined;
  /** The version history is open. */
  versions: boolean;
  onEdit: (command: EditCommand) => void;
  onVersions: () => void;
  onShortcuts: () => void;
}) {
  const t = useMessages();
  const statuses = STATUSES.map((status) => ({ value: status, label: t.status[status] }));
  const agentLabel = agentTitle(Option.fromUndefinedOr(agent), t);

  const askingText =
    asking === undefined ? undefined : t.item.asking(agentLabel, asking === "question");

  const workingText = t.item.working(agentLabel);

  const download = useDownload(item.id);
  const { player } = useEditorSession();

  const source = live ? { doc: live } : media ? { path: media } : undefined;

  function afterSave(path: string) {
    if (live) {
      itemStore(item.id, item).reload();
      filmStore(item.id).reload();
    }

    api.verify(item.id).then((reports) => {
      const failed = reports
        .find((report) => path === report.file || path.endsWith(`/${report.file}`))
        ?.checks.filter((check) => !check.ok);

      if (failed !== undefined && failed.length > 0)
        toast.warning(t.item.uploadWarning, {
          description: failed.map((check) => `${check.name}: ${check.detail}`).join("\n"),
        });
    }, sendFailed);
  }

  return (
    <div className="flex shrink-0 items-center gap-2">
      <CreativeHistory item={item} />
      {!planning && (
        <PlanningEntryButton
          item={item}
          variant="quiet"
          labelClassName="@max-5xl/title:sr-only"
          blocked={editing || locked || versions}
        />
      )}
      {running && askingText !== undefined ? (
        <Hint label={askingText}>
          <Badge variant="outline" aria-label={askingText}>
            <span className="size-1.5 rounded-full bg-selection" />
            <span className="@max-5xl/title:sr-only">{askingText}</span>
          </Badge>
        </Hint>
      ) : running ? (
        <Hint label={workingText}>
          <Badge variant="secondary" aria-label={workingText}>
            <Spinner data-icon="inline-start" />
            <span className="@max-5xl/title:sr-only">{workingText}</span>
          </Badge>
        </Hint>
      ) : null}
      {!planning && (
        <>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Hint label={t.history.undo} keys={EDIT_KEYS.undo}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t.history.undo}
                disabled={editing || locked || running || Option.isNone(undoable(item.history))}
                onMouseDown={keepFocus}
                onClick={() => onEdit("undo")}
              >
                <Undo2Icon />
              </Button>
            </Hint>
            <Hint label={t.history.redo} keys={EDIT_KEYS.redo}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t.history.redo}
                disabled={editing || locked || running || Option.isNone(redoable(item.history))}
                onMouseDown={keepFocus}
                onClick={() => onEdit("redo")}
              >
                <Redo2Icon />
              </Button>
            </Hint>
            <Hint label={t.history.title}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t.history.title}
                disabled={(editing || locked) && !versions}
                aria-expanded={versions}
                onMouseDown={keepFocus}
                onClick={onVersions}
              >
                <HistoryIcon />
              </Button>
            </Hint>
            <Hint label={t.shortcuts.open} keys="?">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t.shortcuts.open}
                onMouseDown={keepFocus}
                onClick={onShortcuts}
              >
                <KeyboardIcon />
              </Button>
            </Hint>
          </div>
          {editing || !source ? null : (
            <Button
              variant="outline"
              size="sm"
              disabled={locked || download.busy || (!!live && running)}
              onClick={() => {
                download.start({
                  title: item.doc.title,
                  media: item.media,
                  source:
                    "doc" in source ? { doc: source.doc, time: player.getState().time } : source,
                  onSaved: afterSave,
                });
              }}
            >
              {download.busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <DownloadIcon data-icon="inline-start" />
              )}
              <span className="@max-5xl/title:sr-only">
                {download.busy ? t.render.exporting : t.item.download}
              </span>
            </Button>
          )}
          <Select
            items={statuses}
            value={item.doc.status}
            onValueChange={(status: Status | null) => {
              if (status !== null) void saveDetails(item, { status }).catch(sendFailed);
            }}
          >
            <Hint label={t.item.statusHint}>
              <SelectTrigger
                size="sm"
                variant="ghost"
                aria-label={t.item.status}
                aria-description={t.item.statusHint}
              >
                <StatusDot status={item.doc.status} />
                <SelectValue className="@max-5xl/title:sr-only" />
              </SelectTrigger>
            </Hint>
            <SelectContent alignItemWithTrigger={false}>
              {statuses.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      )}
    </div>
  );
}
