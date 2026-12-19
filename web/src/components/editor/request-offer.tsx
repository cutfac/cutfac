import { Option } from "effect";
import { CheckIcon, ClipboardCopyIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

import type { AgentStatus, Feedback } from "../../api.ts";
import { agentInstalled, href } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import { AGENTS } from "../../lib/models.ts";
import type { RequestActions } from "./request-actions.ts";

/** The next step a request offers in the chat, with the line that explains it. */
export function RequestOffer({
  feedback,
  statuses,
  offer,
  onResolve,
  actions,
}: {
  feedback: Feedback;
  statuses: ReadonlyArray<AgentStatus> | undefined;
  offer: Option.Option<"send" | "retry" | "finish">;
  onResolve: (feedback: Feedback) => void;
  actions: RequestActions;
}) {
  const t = useMessages();

  return (
    <>
      {Option.contains(offer, "send") ? (
        <p className="text-sm text-muted-foreground">{t.chat.notSent}</p>
      ) : null}
      {Option.contains(offer, "finish") ? (
        <p className="text-sm text-muted-foreground">{t.chat.savedFilmOpen}</p>
      ) : null}
      {Option.isNone(offer) ? null : (
        <RunActions
          feedback={feedback}
          statuses={statuses}
          kind={offer.value === "send" ? "run" : offer.value}
          onResolve={onResolve}
          actions={actions}
        />
      )}
    </>
  );
}

function RunActions({
  feedback,
  statuses,
  kind,
  onResolve,
  actions,
}: {
  feedback: Feedback;
  statuses: ReadonlyArray<AgentStatus> | undefined;
  kind: "run" | "retry" | "finish";
  onResolve: (feedback: Feedback) => void;
  actions: RequestActions;
}) {
  const none =
    statuses !== undefined && !AGENTS.some(({ agent }) => agentInstalled(statuses, agent));

  const t = useMessages();

  const labelOf = (label: string) => {
    if (kind === "retry") return t.chat.retryWith(label);

    if (kind === "finish") return t.chat.finishWith(label);

    return t.chat.runWith(label);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {AGENTS.map(({ agent, label }) => (
        <Button
          key={agent}
          variant="soft"
          pill
          size="xs"
          disabled={!agentInstalled(statuses, agent)}
          onClick={() => actions.run(feedback, agent)}
        >
          {labelOf(label)}
        </Button>
      ))}
      {kind === "finish" ? (
        <Button pill size="xs" onClick={() => onResolve(feedback)}>
          <CheckIcon data-icon="inline-start" />
          {t.chat.doneAsIs}
        </Button>
      ) : null}
      <Button variant="ghost" pill size="xs" onClick={() => actions.copy(feedback)}>
        <ClipboardCopyIcon data-icon="inline-start" />
        {t.chat.copyPrompt}
      </Button>
      {none ? (
        <a href={href("setup")} className="text-xs text-muted-foreground underline">
          {t.chat.connectAgent}
        </a>
      ) : null}
    </div>
  );
}
