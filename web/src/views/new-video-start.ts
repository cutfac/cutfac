import { Option } from "effect";

import { planningOnly, type CreativeRequest } from "../../../src/core/creative.ts";
import {
  api,
  type AgentChoice,
  type ItemPointer,
  type ModelSettings,
  type Upload,
} from "../api.ts";
import { editInput, postRequest, requestAttempt } from "../components/editor/request-send.ts";
import { href } from "../hooks.ts";
import type { Messages } from "../i18n/index.ts";
import { initialStage } from "../lib/creative.ts";
import { itemStore, writeItem } from "../lib/item-store.ts";
import { sendFailed } from "../lib/notify.ts";
import { pinFrames } from "../lib/pointer-frames.ts";
import { handFirstDraft, type FirstDraft } from "../lib/pointer-handoff.ts";
import { NO_TARGET } from "../lib/target.ts";

export type StartMode = "auto" | "ideas" | "outline" | "board" | "direct";

export interface FirstAsk {
  readonly text: string;
  readonly mode: StartMode;
  readonly versions: number;
  /** Ideas were asked for with the button rather than written. */
  readonly inspire: boolean;
  /** Files, footage or other videos go with the request. */
  readonly attached: boolean;
}

export interface FirstPlan {
  readonly message: string;
  readonly creative: CreativeRequest | undefined;
  readonly planning: boolean;
}

/**
 * What the first request says and which planning stage it starts, if any. Something attached with
 * nothing written asks for ideas from it; none when there is nothing to send.
 */
export function firstAsk(ask: FirstAsk, c: Messages["creative"]): Option.Option<FirstPlan> {
  const { text, mode, versions, inspire, attached } = ask;
  const kind = inspire || (!text && attached && mode === "auto") ? "ideas" : mode;

  const defaults = {
    auto: c.fromFiles,
    ideas: c.fromFiles,
    outline: c.ideaFile,
    board: c.scriptFile,
    direct: "",
  };

  const message = text || (inspire && !attached ? c.suggest : attached ? defaults[kind] : "");

  if (!message) return Option.none();

  const creative: CreativeRequest | undefined =
    kind === "direct" || text.startsWith("/") || (kind === "auto" && versions > 1)
      ? undefined
      : { kind: kind === "auto" ? initialStage(text) : kind };

  return Option.some({ message, creative, planning: planningOnly(creative) });
}

export interface FirstVideo {
  readonly plan: FirstPlan;
  /** What the user's words or picked idea name the video, if anything. */
  readonly title: Option.Option<string>;
  readonly fallback: string;
  readonly agent: AgentChoice;
  readonly settings: ModelSettings;
  readonly versions: number;
  readonly footage: File | undefined;
  /** The files attached to the request, kept as the video's references. */
  readonly uploads: ReadonlyArray<Upload>;
  readonly pointers: ReadonlyArray<ItemPointer>;
}

/**
 * Make the video, put in what was held, send the first request, and open it in place of this page.
 * Once the video is made it opens whatever fails after, with the request ready to send again.
 */
export async function startVideo(video: FirstVideo) {
  const unpin = pinFrames(video.pointers);

  try {
    await makeVideo(video);
  } finally {
    unpin();
  }
}

async function makeVideo({
  plan: { message, creative, planning },
  title,
  fallback,
  agent,
  settings,
  versions,
  footage,
  uploads,
  pointers,
}: FirstVideo) {
  const made = await api.createItem({ title: Option.getOrElse(title, () => fallback) });
  const count = planning ? 1 : versions;

  const stage =
    creative && Option.isNone(title) ? { ...creative, placeholder: fallback } : creative;

  let attachments: readonly string[] = [];
  let attempt: FirstDraft["attempt"];

  try {
    itemStore(made.id).seed(made);

    const item =
      footage === undefined
        ? made
        : await writeItem(made.id, {
            owns: ["files"],
            send: () => api.uploadMedia(made.id, footage),
          });

    if (!item) return;

    if (uploads.length > 0) {
      const saved = await writeItem(item.id, {
        owns: ["files"],
        send: () => api.uploadReferences(item.id, uploads),
        accept: (answer) => answer.item,
      });

      if (!saved) return;
      attachments = saved.added;
    }

    const input = {
      ...(stage && { creative: stage }),
      ...editInput(
        message,
        agent,
        settings,
        planning ? undefined : item.media[0],
        NO_TARGET,
        count,
        attachments,
        "steer",
        undefined,
        pointers,
      ),
    };

    attempt = requestAttempt(item.id, input);
    await postRequest(item, input, attempt);
  } catch (cause) {
    sendFailed(cause);
    handFirstDraft(made.id, {
      message,
      agent,
      settings,
      versions: count,
      attachments,
      pointers,
      creative: stage,
      attempt,
    });
  }

  location.replace(href("item", made.id));
}
