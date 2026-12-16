import { Option } from "effect";
import { CheckIcon, ChevronDownIcon, RefreshCwIcon } from "lucide-react";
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

import { api, type AgentChoice, type AgentName, type AgentStatus } from "../../api.ts";
import { agentInstalled, publishAgentStatuses } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  AGENTS,
  agentLabel,
  effortLabel,
  effortsFor,
  modelLabel,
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

  const shown =
    agent === "queue"
      ? t.composer.queue
      : settings.model === undefined
        ? (Option.getOrUndefined(status)?.defaultModel ?? m.defaultModel)
        : modelLabel(status, settings.model);

  const destination = agent === "queue" ? shown : `${agentLabel(agent)} · ${shown}`;

  const title = `${t.composer.agent}: ${destination}`;

  const efforts = Option.match(status, {
    onNone: () => [],
    onSome: (known) => effortsFor(known, settings.model),
  });

  function choose(runner: AgentName, model?: string) {
    const known = statusOf(statuses, runner);
    const next = model === undefined ? {} : { ...picks[runner], model };

    onPick(runner, Option.isSome(known) ? usableSettings(known, next) : undefined);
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
          aria-label={m.model}
          initialFocus={search}
          className="max-h-(--available-height) w-80 max-w-(--available-width)"
        >
          <Tabs key={initial} defaultValue={initial} className="min-h-0">
            <TabsList aria-label={t.composer.agent} className="w-full shrink-0">
              {AGENTS.map(({ agent: runner, label }) => (
                <TabsTrigger
                  key={runner}
                  value={runner}
                  disabled={!agentInstalled(statuses, runner)}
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

              return (
                <TabsContent key={runner} value={runner} className="min-h-0">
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
                      <CommandList className="mt-1 h-64">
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
      .agents()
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
