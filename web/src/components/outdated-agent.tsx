import { XIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";

import { api, type AgentStatus } from "../api.ts";
import { agentStatusRevision, publishAgentStatuses, refreshAgentStatuses } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";

const dismissed = new Set<string>();

const listeners = new Set<() => void>();

const agentUpdateSeq = new Map<AgentStatus["agent"], number>();

const agentPublishedSeq = new Map<AgentStatus["agent"], number>();

const dismissKey = (agent: string, latest: string) => `${agent}:${latest}`;

function dismissUpdate(key: string) {
  dismissed.add(key);

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

type Notice =
  | { mode: "outdated"; target: string; command: string }
  | { mode: "available"; target: string; command: string };

function versionParts(version: string) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);

  if (match === null) return undefined;

  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function reaches(version: string, target: string) {
  const have = versionParts(version);
  const want = versionParts(target);

  if (have === undefined || want === undefined) return version === target;

  if (have.major !== want.major) return have.major > want.major;

  if (have.minor !== want.minor) return have.minor > want.minor;

  return have.patch >= want.patch;
}

function OutdatedAgent({
  agent,
  version,
  notice,
  className,
  onUpdated,
}: {
  agent: AgentStatus["agent"];
  version: string;
  notice: Notice;
  className?: string | undefined;
  onUpdated?: (() => void) | undefined;
}) {
  const t = useMessages();
  const messageId = useId();
  const [state, setState] = useState<"idle" | "updating" | "failed">("idle");
  const activeRef = useRef(true);

  useLayoutEffect(() => {
    activeRef.current = true;

    return () => {
      activeRef.current = false;
    };
  }, []);

  const name = t.setup.agents[agent];
  const busy = state === "updating";

  const update = () => {
    const seq = (agentUpdateSeq.get(agent) ?? 0) + 1;
    agentUpdateSeq.set(agent, seq);
    const startedRevision = agentStatusRevision();
    const onDone = onUpdated;
    const successMessage = t.setup.agentUpdated;

    setState("updating");
    api.updateAgent(agent).then(
      (list) => {
        if (seq <= (agentPublishedSeq.get(agent) ?? 0)) {
          if (activeRef.current) setState("idle");

          return;
        }

        const checked = list.find((entry) => entry.agent === agent);
        const checkedVersion = checked?.version;

        if (
          checked === undefined ||
          checkedVersion === undefined ||
          checked.outdated !== undefined ||
          (notice.mode === "available" && checked.updateAvailable !== undefined) ||
          !reaches(checkedVersion, notice.target)
        ) {
          if (activeRef.current) setState("failed");

          return;
        }

        if (activeRef.current) setState("idle");

        agentPublishedSeq.set(agent, seq);

        if (agentStatusRevision() === startedRevision) {
          publishAgentStatuses(list);
        } else {
          void refreshAgentStatuses();
        }

        onDone?.();
        toast.success(successMessage(name, checkedVersion));
      },
      () => {
        if (seq <= (agentPublishedSeq.get(agent) ?? 0)) {
          if (activeRef.current) setState("idle");

          return;
        }

        if (activeRef.current) setState("failed");
      },
    );
  };

  const dismiss = () => {
    if (notice.mode === "available") dismissUpdate(dismissKey(agent, notice.target));
  };

  const failed =
    state === "failed" ? (
      <SelectionArea role="alert" className="mt-1">
        {t.setup.updateFailed}
        <code className="block font-mono break-all text-foreground">{notice.command}</code>
      </SelectionArea>
    ) : null;

  return (
    <div className={className}>
      <div className="flex items-center gap-2">
        <SelectionArea id={messageId} className="min-w-0 flex-1">
          {notice.mode === "outdated"
            ? t.setup.agentOutdated(name, version, notice.target)
            : t.setup.agentUpdateAvailable(name, version, notice.target)}
        </SelectionArea>
        <Button
          type="button"
          variant="outline"
          size={notice.mode === "outdated" ? "sm" : "xs"}
          disabled={busy}
          onClick={update}
          aria-describedby={messageId}
          title={notice.command}
        >
          {busy ? t.onboarding.agent.fixing.outdated : t.onboarding.agent.fix.outdated}
        </Button>
        {notice.mode === "available" ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={busy}
            onClick={dismiss}
            aria-describedby={messageId}
            aria-label={t.setup.dismissUpdate(name)}
            title={t.setup.dismissUpdate(name)}
          >
            <XIcon />
          </Button>
        ) : null}
      </div>
      {failed}
    </div>
  );
}

export function OutdatedAgentNote({
  status,
  className,
  onUpdated,
}: {
  status: AgentStatus;
  className?: string;
  onUpdated?: () => void;
}) {
  const { agent, outdated, updateAvailable, version } = status;
  const key = updateAvailable === undefined ? undefined : dismissKey(agent, updateAvailable.latest);
  const hidden = useSyncExternalStore(subscribe, () => key !== undefined && dismissed.has(key));

  if (version === undefined) return null;

  if (outdated !== undefined)
    return (
      <OutdatedAgent
        key={`${agent}:${version}:outdated:${outdated.minimum}`}
        agent={agent}
        version={version}
        notice={{ mode: "outdated", target: outdated.minimum, command: outdated.update }}
        className={className}
        onUpdated={onUpdated}
      />
    );

  if (updateAvailable === undefined || hidden) return null;

  return (
    <OutdatedAgent
      key={`${agent}:${version}:available:${updateAvailable.latest}`}
      agent={agent}
      version={version}
      notice={{
        mode: "available",
        target: updateAvailable.latest,
        command: updateAvailable.update,
      }}
      className={className}
      onUpdated={onUpdated}
    />
  );
}
