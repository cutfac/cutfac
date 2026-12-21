import type { AgentRun, Feedback, ItemDetail } from "../web/src/api.ts";
import { NO_RUN, type LiveRun } from "../web/src/lib/run.ts";

export const at = (second: number) => new Date(Date.UTC(2026, 9, 14, 0, 0, second)).toISOString();

export const request = (id: string, second: number, extra: Partial<Feedback> = {}): Feedback => ({
  id,
  at: at(second),
  author: "user",
  body: `request ${id}`,
  media: "clip.mp4",
  status: "open",
  ...extra,
});

export const saved = (status: AgentRun["status"]): AgentRun => ({
  agent: "claude",
  status,
  startedAt: at(0),
});

export function itemWith(feedback: Feedback[], extra: Partial<ItemDetail> = {}): ItemDetail {
  return {
    id: "item",
    revisions: { item: "item", planning: "plan", history: "none", kept: "none" },
    dir: "items/item",
    running: false,
    media: [{ name: "clip.mp4", kind: "video", size: 1, mtime: Date.parse(at(0)) }],
    docs: {},
    doc: {
      title: "Item",
      status: "drafting",
      sources: [],
      sessions: {},
      feedback,
    },
    history: { cursor: 0, entries: [], versions: [], heads: {} },
    references: [],
    updatedAt: 0,
    ...extra,
  };
}

export const live = (subject: string, status: LiveRun["status"]): LiveRun => ({
  ...NO_RUN,
  subject,
  agent: "claude",
  status,
});
