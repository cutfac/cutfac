import { Option } from "effect";

import { planningOnly, type CreativeRequest } from "../../../src/core/creative.ts";
import {
  api,
  type AgentChoice,
  type ItemDetail,
  type ItemPointer,
  type ModelSettings,
  type Upload,
} from "../api.ts";
import { editInput, postRequest, requestAttempt } from "../components/editor/request-send.ts";
import { href } from "../hooks.ts";
import type { Messages } from "../i18n/index.ts";
import { handBlankCanvasDraft } from "../lib/blank-canvas-draft.ts";
import { initialStage } from "../lib/creative.ts";
import { markBlankCanvasStart } from "../lib/editor-fields.ts";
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

export interface BlankVideo {
  readonly title: Option.Option<string>;
  readonly fallback: string;
  readonly footage?: File | undefined;
  readonly uploads?: ReadonlyArray<Upload>;
  readonly message?: string | undefined;
  readonly pointers?: ReadonlyArray<ItemPointer> | undefined;
}

export interface UploadedFootage {
  readonly file: File;
  readonly id: string;
  readonly owner: string;
}

export interface BlankAttempt {
  draftKey?: string | undefined;
  owner?: string | undefined;
  item?: ItemDetail | undefined;
  footageSource?: File | undefined;
  uploadSources?: ReadonlyArray<File> | undefined;
  uploadedFootage?: UploadedFootage | undefined;
  added?: ReadonlyArray<string> | undefined;
}

export const blankAttempt = (): BlankAttempt => ({});

function clearAttempt(attempt: BlankAttempt) {
  attempt.draftKey = undefined;
  attempt.owner = undefined;
  attempt.item = undefined;
  attempt.footageSource = undefined;
  attempt.uploadSources = undefined;
  attempt.uploadedFootage = undefined;
  attempt.added = undefined;
}

function sameSources(attempt: BlankAttempt, video: BlankVideo) {
  const uploads = video.uploads ?? [];

  return (
    attempt.footageSource === video.footage &&
    (attempt.uploadSources?.length ?? 0) === uploads.length &&
    uploads.every(({ file }, index) => attempt.uploadSources?.[index] === file)
  );
}

function uploadedReceipt(attempt: BlankAttempt, footage: File, item: ItemDetail) {
  const receipt = attempt.uploadedFootage;

  return (
    receipt !== undefined &&
    receipt.file === footage &&
    receipt.id === item.id &&
    receipt.owner === (item.doc.created ?? "")
  );
}

async function uploadFiles(
  made: ItemDetail,
  { footage, uploads }: Pick<BlankVideo, "footage" | "uploads">,
  attempt?: BlankAttempt,
) {
  const store = itemStore(made.id);
  let item = made;
  const ifMatch = { owner: made.doc.created ?? "" };

  const uploadedFootage =
    footage !== undefined && attempt !== undefined && uploadedReceipt(attempt, footage, item);

  if (footage !== undefined && !uploadedFootage) {
    const ticket = store.ticket();
    let media: ItemDetail | undefined;

    const uploaded = await writeItem(made.id, {
      owns: ["files"],
      send: async () => (media = await api.uploadMedia(made.id, footage, ifMatch)),
      accept: (answer) => {
        media = answer;

        return answer;
      },
    });

    const saved =
      uploaded ??
      (attempt !== undefined && store.current(ticket) && !store.missing ? media : undefined);

    if (!saved) return;
    const owner = saved.doc.created ?? "";

    if (saved.id !== made.id || owner !== (made.doc.created ?? "")) return;
    item = saved;

    if (attempt !== undefined) {
      attempt.item = saved;
      attempt.uploadedFootage = { file: footage, id: saved.id, owner };
    }
  }

  if (!uploads?.length) return { item, added: [] };

  const ticket = store.ticket();
  let added: Awaited<ReturnType<typeof api.uploadReferences>> | undefined;

  const saved = await writeItem(item.id, {
    owns: ["files"],
    send: async () => (added = await api.uploadReferences(item.id, uploads, ifMatch)),
    accept: (answer) => {
      added = answer;

      return answer.item;
    },
  });

  const result =
    saved ?? (attempt !== undefined && store.current(ticket) && !store.missing ? added : undefined);

  if (!result) return;

  if (attempt !== undefined) {
    attempt.item = result.item;
    attempt.added = result.added;
  }

  return result;
}

const blankKey = (video: BlankVideo) =>
  JSON.stringify([
    Option.getOrUndefined(video.title) ?? null,
    video.fallback,
    video.footage ? [video.footage.name, video.footage.size, video.footage.type] : null,
    (video.uploads ?? []).map(({ file, path }) => [path, file.name, file.size]),
    video.message ?? "",
    (video.pointers ?? []).map((pointer) => [
      pointer.item.id,
      pointer.item.created ?? null,
      pointer.part?.key ?? null,
    ]),
  ]);

function ownedItem(item: ItemDetail, attempt: BlankAttempt): ItemDetail | undefined {
  if ((item.doc.created ?? "") !== (attempt.owner ?? "")) return;

  const store = itemStore(item.id);

  if (store.missing) return;

  if (store.data !== undefined && store.data.doc.created !== item.doc.created) return;

  return item;
}

function progress(item: ItemDetail) {
  return item.media.length + item.references.length;
}

export async function startBlankCanvas(
  video: BlankVideo,
  attempt: BlankAttempt = {},
): Promise<boolean> {
  const key = blankKey(video);

  if (attempt.draftKey !== key || !sameSources(attempt, video)) clearAttempt(attempt);
  let made = attempt.item === undefined ? undefined : ownedItem(attempt.item, attempt);

  if (made === undefined && attempt.item !== undefined) clearAttempt(attempt);

  if (made !== undefined) {
    const current = itemStore(made.id).data;

    if (current !== undefined && progress(current) >= progress(made)) made = current;
  }

  if (made === undefined) {
    made = await api.createItem({ title: Option.getOrElse(video.title, () => video.fallback) });
    attempt.owner = made.doc.created ?? "";
  }

  attempt.draftKey = key;
  attempt.item = made;
  attempt.footageSource = video.footage;
  attempt.uploadSources = (video.uploads ?? []).map(({ file }) => file);

  const store = itemStore(made.id);
  store.seed(made);
  const ticket = store.ticket();

  try {
    const saved = await uploadFiles(made, video, attempt);

    if (!saved || !store.current(ticket)) {
      if (!store.current(ticket) || store.missing) clearAttempt(attempt);

      return false;
    }

    store.seed(saved.item);
    clearAttempt(attempt);
    handBlankCanvasDraft(made.id, {
      message: video.message ?? "",
      pointers: video.pointers ?? [],
      attachments: saved.added,
    });
    markBlankCanvasStart(made.id);
    location.replace(href("item", made.id));

    return true;
  } catch (cause) {
    const latest = itemStore(made.id);
    const data = latest.missing ? undefined : latest.data;

    if (latest.missing || (data !== undefined && data.doc.created !== made.doc.created))
      clearAttempt(attempt);
    else if (
      data !== undefined &&
      progress(data) >= (attempt.item === undefined ? 0 : progress(attempt.item))
    )
      attempt.item = data;

    throw cause;
  }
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
    const saved = await uploadFiles(made, { footage, uploads });

    if (!saved) return false;
    const { item } = saved;
    attachments = saved.added;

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
