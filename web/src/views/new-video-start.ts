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
 * If the video is deleted or replaced before it opens, the draft stays here.
 */
export async function startVideo(video: FirstVideo): Promise<boolean> {
  const unpin = pinFrames(video.pointers);

  try {
    return await makeVideo(video);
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
}: FirstVideo): Promise<boolean> {
  const made = await api.createItem({ title: Option.getOrElse(title, () => fallback) });
  const count = planning ? 1 : versions;

  const stage =
    creative && Option.isNone(title) ? { ...creative, placeholder: fallback } : creative;

  let attachments: readonly string[] = [];
  let attempt: FirstDraft["attempt"];
  const store = itemStore(made.id);
  store.seed(made);
  const ticket = store.ticket();

  function handOff() {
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
    store.expire();
  }

  try {
    let item = made;
    const ifMatch = { owner: made.doc.created ?? "" };

    if (footage !== undefined) {
      const uploaded = await writeItem(made.id, {
        owns: ["files"],
        send: () => api.uploadMedia(made.id, footage, ifMatch),
      });

      if (!uploaded) return false;
      item = uploaded;
    }

    if (uploads.length > 0) {
      const saved = await writeItem(item.id, {
        owns: ["files"],
        send: () => api.uploadReferences(item.id, uploads, ifMatch),
        accept: (answer) => answer.item,
      });

      if (!saved) return false;
      item = saved.item;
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
    const receipt = await postRequest(item, input, attempt);

    if (!receipt) {
      if (!store.current(ticket)) return false;
      handOff();
    }
  } catch (cause) {
    sendFailed(cause);

    if (!store.current(ticket)) return false;
    handOff();
  }

  location.replace(href("item", made.id));

  return true;
}
