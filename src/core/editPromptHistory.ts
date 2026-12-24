import { AGENT_TITLE } from "./agentVersion.ts";
import { describeTarget } from "./editTarget.ts";
import type { Item } from "./items.ts";
import type { AgentName, Feedback, FollowUp } from "./schema.ts";

const HISTORY_CHARS = 24_000;

const priorMessage = (message: FollowUp) => ({
  text: message.body,
  question: message.question,
  media: message.media,
  target: message.media === undefined ? undefined : describeTarget(message),
  attachments: message.attachments,
});

export const editHistory = (item: Item, current: Feedback, agent: AgentName): string[] => {
  const title = AGENT_TITLE[agent];
  const lines: string[] = [];
  let remaining = HISTORY_CHARS;

  for (const entry of item.doc.feedback.toReversed()) {
    if (entry.id === current.id || entry.run?.agent !== agent || entry.run.status === "running")
      continue;

    const line = JSON.stringify({
      request: entry.id,
      user: priorMessage(entry),
      followUps: entry.followUps?.map(priorMessage),
      status: entry.run.status,
      reply: entry.run.reply,
      decision: entry.decision,
      picked: entry.variants?.picked,
    });

    remaining -= line.length;

    if (remaining < 0) {
      lines.push(
        `For older context, look up ${title} request ${entry.id} and earlier ${title} edits in ${item.dir}/item.yaml.`,
      );
      break;
    }

    lines.push(line);
  }

  return lines.length === 0
    ? []
    : [
        `Previous ${title} edits on this item, for context only. Do not repeat them.`,
        ...lines.toReversed(),
        "",
      ];
};
