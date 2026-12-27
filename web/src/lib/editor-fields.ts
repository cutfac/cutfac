import type { LiveComposition } from "../../../src/core/composition.ts";
import type { CaptionEdit } from "./caption-edit.ts";
import type { Outline } from "./creative.ts";
import type { StoryRequest } from "./editor-prompt-snapshot.ts";
import type { PlayingCut } from "./playing-cut.ts";
import type { PointerDraft } from "./pointer-draft.ts";
import type { Concept, StoryPick, StoryTarget } from "./storyboard.ts";
import { NO_TARGET, type Target } from "./target.ts";
import type { TimelineWindow } from "./timeline-window.ts";

export interface SessionFields {
  storyRequests: ReadonlyMap<string, StoryRequest>;
  storyPromptDrafts: ReadonlyMap<string, ReadonlyMap<string, string>>;
  draftTokens: ReadonlyMap<string, string | null>;
  storyPick: StoryPick | null | undefined;
  readonly storySelection?:
    | { readonly cuts?: readonly string[]; readonly items?: readonly string[] }
    | undefined;
  canvasJump: string | undefined;
  storyJump: { version: string; target: StoryTarget; preserveFraming?: boolean } | undefined;
  storyDrafts: ReadonlyMap<string, Concept>;
  outlineDrafts: ReadonlyMap<string, Outline>;
  caption: CaptionEdit | undefined;
  target: Target;
  loop: boolean;
  zoom: TimelineWindow | undefined;
  media: string | undefined;
  tab: string;
  history: boolean;
  previewId: string | undefined;
  playingCut: PlayingCut | undefined;
  chatFocus: { readonly id: string; readonly nonce: number } | undefined;
  /** The film taking part of a version would make, shown in the player while the user decides. */
  mergeFilm: LiveComposition | undefined;
  message: string;
  versions: number;
  boxMessage: string;
  boxVersions: number;
  attachments: readonly string[];
  boxAttachments: readonly string[];
  /** Other workspace videos going with the next chat request. */
  pointers: PointerDraft;
  sending: boolean;
  sendingBox: boolean;
  uploading: number;
  uploadingBox: number;
  uploadingReference: number;
}

export const initialFields = (): SessionFields => ({
  storyRequests: new Map(),
  storyPromptDrafts: new Map(),
  draftTokens: new Map(),
  storyPick: undefined,
  canvasJump: undefined,
  storyJump: undefined,
  storyDrafts: new Map(),
  outlineDrafts: new Map(),
  caption: undefined,
  target: NO_TARGET,
  loop: true,
  zoom: undefined,
  media: undefined,
  tab: "chat",
  history: false,
  previewId: undefined,
  playingCut: undefined,
  chatFocus: undefined,
  mergeFilm: undefined,
  message: "",
  versions: 1,
  boxMessage: "",
  boxVersions: 1,
  attachments: [],
  boxAttachments: [],
  pointers: [],
  sending: false,
  sendingBox: false,
  uploading: 0,
  uploadingBox: 0,
  uploadingReference: 0,
});

const blankCanvasStarts = new Set<string>();

/** A video created to open on the blank canvas, even when footage or files came with it. */
export function markBlankCanvasStart(itemId: string) {
  blankCanvasStarts.add(itemId);
}

export function startsOnBlankCanvas(itemId: string) {
  return blankCanvasStarts.has(itemId);
}

export function clearBlankCanvasStart(itemId: string) {
  blankCanvasStarts.delete(itemId);
}
