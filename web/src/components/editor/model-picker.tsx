import { Option } from "effect";
import { CheckIcon, ChevronDownIcon, ClipboardCopyIcon, RefreshCwIcon } from "lucide-react";
import { useRef, useState } from "react";

import { AgentLogo } from "@/components/agent-logo";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroupButton } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { isAcpAgent } from "../../../../src/core/schema.ts";
import { api, type AgentChoice, type AgentName, type AgentStatus } from "../../api.ts";
import { agentInstalled, publishAgentStatuses } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  AGENTS,
  effortLabel,
  effortsFor,
  sendDestination,
  sendModel,
  statusOf,
  usableSettings,
  type ModelPicks,
  type PickModel,
} from "../../lib/models.ts";
import { sendFailed } from "../../lib/notify.ts";

interface ModelPickerProps {
  statuses: ReadonlyArray<AgentStatus> | undefined;
  agent: AgentChoice;
  picks: ModelPicks;
  onPick: PickModel;
}

function matchModel(id: string, query: string, names: string[] = []) {
  const label = [id, ...names].join(" ").toLowerCase();

  return Number(
    query
      .toLowerCase()
      .split(/\s+/)
      .every((word) => label.includes(word)),
  );
}

export function ModelPicker({ statuses, agent, picks, onPick }: ModelPickerProps) {
  const t = useMessages();
  const m = t.composer.models;
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const status = statusOf(statuses, agent);
  const settings = picks[agent];

  const initial =
    agent !== "queue" && agentInstalled(statuses, agent)
      ? agent
      : AGENTS.find((entry) => agentInstalled(statuses, entry.agent))?.agent;

  const shown = agent === "queue" ? t.composer.queue : sendModel(status, settings, t);

  const destination = sendDestination(statuses, agent, picks, t);

  const title = `${t.composer.agent}: ${destination}`;

  const efforts = Option.match(status, {
    onNone: () => [],
    onSome: (known) => effortsFor(known, settings.model),
  });

  function choose(runner: AgentName, model?: string) {
    const known = statusOf(statuses, runner);
    const previous = picks[runner];

    if (model === undefined) onPick(runner, {});
    else if (runner === "opencode" && previous.model === model) onPick(runner, previous);
    else onPick(runner, usableSettings(known, { ...previous, model }));
    setOpen(false);
  }

  function chooseQueue() {
    onPick("queue", undefined);
    setOpen(false);
  }

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={<InputGroupButton title={title} aria-label={title} className="min-w-0 shrink" />}
        >
          {agent !== "queue" ? <AgentLogo agent={agent} className="size-3.5" /> : null}
          <span className="truncate">{shown}</span>
          <ChevronDownIcon className="text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          tight
          aria-label={t.composer.agent}
          initialFocus={search}
          className="max-h-(--available-height) w-80 max-w-(--available-width)"
        >
          <div className="flex flex-col gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-auto w-full justify-start text-left whitespace-normal"
              aria-pressed={agent === "queue"}
              onClick={chooseQueue}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2 py-0.5">
                <ClipboardCopyIcon
                  className={agent === "queue" ? "text-foreground" : "text-muted-foreground"}
                />
                <span className="flex min-w-0 flex-1 flex-col items-start">
                  <span className="font-medium">{t.composer.queue}</span>
                  <span className="text-xs font-normal text-muted-foreground">
                    {t.composer.queueHint}
                  </span>
                </span>
              </span>
              {agent === "queue" ? <CheckIcon /> : null}
            </Button>
            <Tabs key={initial} defaultValue={initial} className="min-h-0">
              <TabsList
                aria-label={t.composer.agent}
                className="grid w-full shrink-0 grid-cols-2 group-data-horizontal/tabs:h-auto"
              >
                {AGENTS.map(({ agent: runner, label }) => (
                  <TabsTrigger
                    key={runner}
                    value={runner}
                    disabled={!agentInstalled(statuses, runner)}
                    className="h-8"
                  >
                    <AgentLogo agent={runner} className="size-3.5" />
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {AGENTS.map(({ agent: runner, label }) => {
                if (!agentInstalled(statuses, runner)) return null;

                const known = statuses?.find((entry) => entry.agent === runner);
                const selected = agent === runner ? settings.model : undefined;
                const saved = picks[runner].model;

                const unlisted =
                  isAcpAgent(runner) &&
                  saved !== undefined &&
                  !known?.models.some(({ id }) => id === saved);

                return (
                  <TabsContent key={runner} value={runner} className="min-h-0">
                    {unlisted ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="w-full justify-start"
                        title={m.unlisted(saved)}
                        onClick={() => {
                          onPick(runner, picks[runner]);
                          setOpen(false);
                        }}
                      >
                        <span className="truncate">{m.unlisted(saved)}</span>
                        {selected === saved ? <CheckIcon className="ml-auto" /> : null}
                      </Button>
                    ) : null}
                    {known === undefined || known.models.length === 0 ? (
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="flex-1"
                          onClick={() => choose(runner)}
                        >
                          {known?.defaultModel ?? m.defaultModel}
                        </Button>
                        <CheckAgain />
                      </div>
                    ) : (
                      <Command
                        label={m.search(label)}
                        defaultValue={selected ?? ""}
                        filter={matchModel}
                      >
                        <CommandInput ref={search} placeholder={m.search(label)} />
                        <CommandList className="mt-1 h-60">
                          <CommandEmpty>{t.palette.empty}</CommandEmpty>
                          {known.models.map(({ id, label: name }) => (
                            <CommandItem
                              key={id}
                              value={id}
                              title={id}
                              keywords={[name]}
                              aria-current={id === selected}
                              onSelect={() => choose(runner, id)}
                            >
                              <span className="truncate">{name}</span>
                              {id === selected ? <CheckIcon className="ml-auto" /> : null}
                            </CommandItem>
                          ))}
                        </CommandList>
                      </Command>
                    )}
                  </TabsContent>
                );
              })}
              {initial === undefined ? (
                <div className="flex items-center justify-between gap-1 pl-2">
                  <span className="text-sm text-muted-foreground">{t.setup.agentMissing}</span>
                  <CheckAgain />
                </div>
              ) : null}
            </Tabs>
          </div>
        </PopoverContent>
      </Popover>
      {agent !== "queue" && efforts.length > 0 ? (
        <EffortPicker
          efforts={efforts}
          value={settings.effort}
          onPick={(effort) => onPick(agent, { ...settings, effort })}
        />
      ) : null}
    </>
  );
}

function CheckAgain() {
  const label = useMessages().onboarding.agent.checkAgain;
  const [checking, setChecking] = useState(false);

  function retry() {
    setChecking(true);
    void api
      .agents({ fresh: true })
      .then(publishAgentStatuses, sendFailed)
      .finally(() => setChecking(false));
  }

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      title={label}
      aria-label={label}
      disabled={checking}
      onClick={retry}
    >
      <RefreshCwIcon className={checking ? "animate-spin" : undefined} />
    </Button>
  );
}

function EffortPicker({
  efforts,
  value,
  onPick,
}: {
  efforts: ReadonlyArray<string>;
  value: string | undefined;
  onPick: (value: string) => void;
}) {
  const t = useMessages();
  const m = t.composer.models;
  const shown = value === undefined ? m.defaultEffort : effortLabel(value, t);
  const title = `${m.effort}: ${shown}`;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<InputGroupButton title={title} aria-label={title} />}>
        {shown}
        <ChevronDownIcon className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-auto min-w-40">
        <DropdownMenuRadioGroup value={value ?? ""} onValueChange={onPick}>
          {efforts.map((effort) => (
            <DropdownMenuRadioItem key={effort} value={effort} closeOnClick>
              {effortLabel(effort, t)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
