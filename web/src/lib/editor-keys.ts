import { Data, Match, Option } from "effect";
import { useEffect, useEffectEvent } from "react";

import type { Player } from "./player.ts";
import { isEmptyTarget, withEnd, withStart, type Target } from "./target.ts";

/** Where typing goes to the element, so the editor's single-key shortcuts stay out of the way. */
const TEXT_ENTRY =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='dialog'], [role='alertdialog'], [role='listbox'], [role='menu']";

/** Controls that Space and the arrow keys already operate. */
const CONTROL =
  "button, a[href], [role='button'], [role='tab'], [role='option'], [role='slider'], [role='separator']";

const within = (target: EventTarget | null, selector: string) =>
  target instanceof Element && target.closest(selector) !== null;

/** What one of the editor's single-key shortcuts asks for. */
export type EditorKey = Data.TaggedEnum<{
  Shortcuts: {};
  PlayPause: {};
  Mute: {};
  MarkIn: {};
  MarkOut: {};
  Loop: {};
  Step: { readonly frames: number };
  /** Jump to the video's start or end, or to the selection's in or out point. */
  Go: { readonly to: "start" | "end" | "in" | "out" };
  Clear: {};
}>;

export const EditorKey = Data.taggedEnum<EditorKey>();

/** Where a `Go` key lands, in seconds; none when the selection has no such edge. */
export const goTime = (
  to: "start" | "end" | "in" | "out",
  duration: number,
  selection: { readonly start?: number | undefined; readonly end?: number | undefined },
): Option.Option<number> =>
  Option.fromUndefinedOr({ start: 0, end: duration, in: selection.start, out: selection.end }[to]);

/** The shortcut a key press is, if any: none while typing, or with a modifier held. */
export function editorKey(event: KeyboardEvent): Option.Option<EditorKey> {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return Option.none();

  if (event.metaKey || event.ctrlKey || event.altKey || within(event.target, TEXT_ENTRY)) {
    return Option.none();
  }

  // `?` is Shift and a different key on each layout, so it goes by the character.
  if (event.key === "?") return Option.some(EditorKey.Shortcuts());

  const onControl = within(event.target, CONTROL);

  switch (event.code) {
    case "Space":
      return onControl ? Option.none() : Option.some(EditorKey.PlayPause());

    case "KeyM":
      return Option.some(EditorKey.Mute());

    case "KeyI":
      return Option.some(event.shiftKey ? EditorKey.Go({ to: "in" }) : EditorKey.MarkIn());

    case "KeyO":
      return Option.some(event.shiftKey ? EditorKey.Go({ to: "out" }) : EditorKey.MarkOut());

    case "Home":
      return Option.some(EditorKey.Go({ to: "start" }));

    case "End":
      return Option.some(EditorKey.Go({ to: "end" }));

    case "KeyL":
      return Option.some(EditorKey.Loop());

    case "ArrowLeft":
    case "ArrowRight": {
      // A frame, or ten with Shift, as in Final Cut Pro.
      const frames = (event.code === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 10 : 1);

      return onControl ? Option.none() : Option.some(EditorKey.Step({ frames }));
    }

    case "Escape":
      return Option.some(EditorKey.Clear());

    default:
      return Option.none();
  }
}

/** Hand each of the editor's shortcuts pressed on the page to `press`; one it acts on stops there. */
export function useEditorKeys(press: (key: EditorKey) => boolean) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const key = editorKey(event);

    if (Option.isSome(key) && press(key.value)) event.preventDefault();
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);

    addEventListener("keydown", listener);

    return () => removeEventListener("keydown", listener);
  }, []);
}

interface PlaybackKeys {
  player: Player;
  video: boolean;
  fps: number;
  target: Target;
  hasGhost: boolean;
  previewing: boolean;
  point: (change: (current: Target) => Target) => void;
  clear: () => void;
  closePreview: () => void;
  toggleLoop: () => void;
  onShortcuts: () => void;
}

export function usePlaybackKeys({
  player,
  video,
  fps,
  target,
  hasGhost,
  previewing,
  point,
  clear,
  closePreview,
  toggleLoop,
  onShortcuts,
}: PlaybackKeys) {
  useEditorKeys((key) => {
    const now = () => player.getState().time;

    const onVideo = (action: () => void) => {
      if (!video) return false;

      action();

      return true;
    };

    return Match.valueTags(key, {
      Shortcuts: () => {
        onShortcuts();

        return true;
      },
      PlayPause: () => onVideo(() => player.toggle()),
      Mute: () => onVideo(() => player.toggleMute()),
      MarkIn: () => onVideo(() => point((current) => withStart(current, now(), fps))),
      MarkOut: () => onVideo(() => point((current) => withEnd(current, now(), fps))),
      Loop: () => onVideo(toggleLoop),
      Step: ({ frames }) => onVideo(() => player.step(frames / fps)),
      Go: ({ to }) =>
        Option.match(goTime(to, player.getState().duration, target), {
          onNone: () => false,
          onSome: (at) => onVideo(() => player.seek(at)),
        }),
      Clear: () => {
        if (previewing) {
          closePreview();

          return true;
        }

        if (isEmptyTarget(target) && !hasGhost) return false;

        clear();

        return true;
      },
    });
  });
}
