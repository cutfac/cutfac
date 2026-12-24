import { GlobeIcon, ShieldQuestionIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import type { Answer, Approval, ApprovalAnswer } from "../../approvalsApi.ts";
import { useMessages } from "../../i18n/index.ts";
import { sendFailed } from "../../lib/notify.ts";

/** Answer what the agent asks; resolves once the answer reached the server. */
export type OnAnswer = (approval: Approval, answer: Answer) => Promise<void>;

type ApprovalNotice = NonNullable<Approval["notices"]>[number];

const INFO_NOTICES = new Set<ApprovalNotice>(["mcp-empty-args", "mcp-supplied-args"]);

/**
 * What the agent asks before it uses a tool, with the answers its own prompt gives in a terminal.
 * The heading says what kind of thing it wants to do, and what Always allow covers is spelled out
 * under the answers rather than hidden. The run waits on it; it goes once the run says the request
 * is settled.
 */
export function ApprovalCard({
  approval,
  agent,
  onAnswer,
}: {
  approval: Approval;
  /** The agent's name, as the board shows it. */
  agent: string;
  onAnswer: OnAnswer;
}) {
  const t = useMessages();
  const [busy, setBusy] = useState(false);

  const answer = (choice: ApprovalAnswer) => {
    setBusy(true);
    // An answer that didn't go through leaves the request to answer again.
    onAnswer(approval, choice).catch((cause: unknown) => {
      setBusy(false);
      sendFailed(cause);
    });
  };

  const kind = approval.kind ?? "tool";
  const notices = approval.notices === undefined ? [] : [...new Set(approval.notices)];

  // A tool the board can't name a kind for keeps the agent's own sentence for it, when it gives one.
  const title =
    kind === "tool" && approval.once === undefined && approval.title !== undefined
      ? approval.title
      : t.approval.asks(agent, kind, approval.tool);

  return (
    <Alert>
      <ShieldQuestionIcon />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="mt-1">
        <div className="flex flex-col gap-2.5">
          {approval.once !== undefined && approval.title && approval.title !== approval.detail ? (
            <div className="break-all whitespace-pre-wrap">{approval.title}</div>
          ) : null}
          {approval.network === true ? (
            <Badge variant="secondary">
              <GlobeIcon />
              {t.approval.network}
            </Badge>
          ) : null}
          {approval.detail === undefined ? null : (
            <pre className="max-h-40 overflow-y-auto rounded-2xl bg-muted px-2.5 py-2 font-mono text-xs break-all whitespace-pre-wrap text-foreground">
              {approval.detail}
            </pre>
          )}
          {notices.length === 0 ? null : (
            <div className="flex flex-col gap-1.5">
              {notices.map((notice) =>
                INFO_NOTICES.has(notice) ? (
                  <p key={notice} className="text-xs text-muted-foreground">
                    {t.approval.notices[notice]}
                  </p>
                ) : (
                  <div
                    key={notice}
                    className="flex items-start gap-1.5 text-xs font-medium text-foreground"
                  >
                    <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
                    <span>{t.approval.notices[notice]}</span>
                  </div>
                ),
              )}
            </div>
          )}
          {approval.reason === undefined ? null : <div>{approval.reason}</div>}
          <div className="flex flex-wrap gap-2">
            {approval.once === false ? null : (
              <Button size="sm" disabled={busy} onClick={() => answer("allow")}>
                {approval.once ? t.approval.once : t.approval.allow}
              </Button>
            )}
            {approval.always ? (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => answer("always")}>
                {t.approval.always}
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => answer("deny")}>
              {t.approval.deny}
            </Button>
          </div>
          {approval.always ? (
            <p className="text-xs text-muted-foreground">
              {t.approval.keeps(agent, approval.rules, approval.session === true)}
            </p>
          ) : null}
        </div>
      </AlertDescription>
    </Alert>
  );
}
