import type { ReuseMessage } from "@/components/sent-message";

import type { Composition } from "../../../../src/core/composition.ts";
import type { PartPreview } from "../../../../src/core/variantMergeSchema.ts";
import type {
  AgentName,
  Feedback,
  FollowUp,
  ItemDetail,
  MediaVersion,
  Variant,
} from "../../api.ts";
import type { Target } from "../../lib/target.ts";
import type { OnAnswer } from "./approval-card.tsx";

/** What taking part of a version decides: a side for each item, and whether to cut at the edge. */
export interface PartOptions {
  readonly choices?: Readonly<Record<string, "mine" | "theirs">>;
  readonly split?: boolean;
}

/** What the chat can do with a request; one object so each message takes one prop for it. */
export interface RequestActions {
  film: Composition | undefined;
  reuse: ReuseMessage;
  show: (feedback: FollowUp) => void;
  retarget: (feedback: Feedback) => void;
  point: (target: Target, name?: string) => void;
  compare: () => void;
  run: (feedback: Feedback, agent: AgentName) => void;
  copy: (feedback: Feedback) => void;
  stop: () => void;
  /** Answer what the agent asks before using a tool; resolves once the answer was sent. */
  answer: OnAnswer;
  /** Send the user's answer to the question the agent ended its run with, as the next request. */
  reply: (feedback: Feedback, body: string) => Promise<void>;
  approve: (feedback: Feedback) => void;
  /** Roll the media back to before the request; resolves once it is back. */
  restore: (feedback: Feedback) => Promise<void>;
  /** Put one of the versions the agent saved in the media; resolves once it is there. */
  pick: (feedback: Feedback, variant: Variant) => Promise<void>;
  /** What taking only the request's part of `variant` would make; changes nothing. */
  previewPart: (feedback: Feedback, variant: Variant, options: PartOptions) => Promise<PartPreview>;
  /** Take the part previewed at `revision`; resolves once the item shows it, rejects if refused. */
  applyPart: (
    feedback: Feedback,
    variant: Variant,
    options: PartOptions & { readonly revision: string },
  ) => Promise<void>;
  /** Put back the version a kept request left the media in; resolves once it is there. */
  backTo: (feedback: Feedback, version: MediaVersion) => Promise<void>;
  /** Change a waiting request; resolves once the change is saved. */
  reword: (feedback: Feedback, body: string) => Promise<void>;
  cancel: (feedback: Feedback) => void;
  /** Replace the item the chat is showing, merging a newer planning book. */
  onItem: (item: ItemDetail) => void;
}
