import type { ReactNode } from "react";

import type { Approval, ApprovalKind } from "../approvalsApi.ts";

type ApprovalNotice = NonNullable<Approval["notices"]>[number];

/** Rules as the agent writes them, so they read as names rather than prose. */
const code = (rules: ReadonlyArray<string>) => (
  <span className="font-mono">{rules.join(", ")}</span>
);

/** What the agent asks on the board before it uses a tool, as it would ask in a terminal. */
export const approvalEn = {
  /** The heading: what the agent wants to do, by the kind of request. */
  asks: (agent: string, kind: ApprovalKind, tool: string) =>
    ({
      command: `${agent} wants to run a command`,
      network: `${agent} wants to reach the internet`,
      edit: `${agent} wants to change files`,
      access: `${agent} asks for more access`,
      mcp: `${agent} wants to call an MCP tool`,
      tool: `${agent} wants to use ${tool}`,
      question: `${agent} asks you`,
    })[kind],
  /** A badge on a request that lets the agent reach the internet. */
  network: "Internet access",
  notices: {
    "mcp-empty-args": "No arguments.",
    "mcp-supplied-args": "Arguments included (hidden).",
    "mcp-unverified": "Could not verify which MCP server and tool this calls.",
    "mcp-conflicting": "Conflicting or incomplete tool details (hidden). Check before allowing.",
    "mcp-command": "Includes a command. Check carefully before allowing.",
    "mcp-address": "Includes a web or network address. Check before allowing.",
    "mcp-unrecognized": "Includes extra or hidden details not shown here. Check before allowing.",
  } satisfies Record<ApprovalNotice, string>,
  allow: "Allow",
  once: "Allow once",
  always: "Always allow",
  /** Under the answers: what Always allow stops the agent asking about, and for how long. */
  keeps: (agent: string, rules: ReadonlyArray<string>, session: boolean): ReactNode => {
    const what = rules.length === 0 ? "this" : code(rules);

    return session ? (
      <>
        Always allow: {agent} won't ask again for {what} in this conversation.
      </>
    ) : (
      <>
        Always allow: {agent} won't ask again for {what}.
      </>
    );
  },
  deny: "Deny",
  /** The agent's questions, asked with its own tool. */
  question: {
    required: "Required",
    optional: "Optional",
    customRequired: "Written answer required",
    number: "Number",
    integer: "Whole number",
    text: "Characters",
    list: "Choices",
    invalid: "Check your answer",
    /** In the field for an answer of the user's own. */
    other: "Or write your own",
    /** In the field for a secret the agent asks for. */
    secret: "Type it here",
    send: "Send",
    decline: "Decline",
    cancel: "Cancel",
    /** Goes on without answering. */
    skip: "Skip",
  },
  /** By the spinner while the run waits on an answer. */
  waiting: "Waiting for your answer…",
};

export type ApprovalMessages = typeof approvalEn;
