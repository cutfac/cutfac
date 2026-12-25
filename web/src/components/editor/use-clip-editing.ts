import { Option, Result } from "effect";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import type { ClipCommand } from "../../../../src/core/clipCommands.ts";
import { anchorSelection, positionAfter } from "../../../../src/core/clipSelection.ts";
import {
  changedRanges,
  secondsAt,
  totalFrames,
  type Composition,
  type LiveComposition,
} from "../../../../src/core/composition.ts";
import type { ItemDetail } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import {
  openFootage,
  previewCommand,
  saveCommand,
  startFilm,
  type Footage,
  type PrepareFootage,
} from "../../lib/clip-edit.ts";
import type { LiveFilm } from "../../lib/composition-preview.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { StaleWrite } from "../../lib/item-store.ts";
import { sendFailed, STALE_WRITE_TOAST } from "../../lib/notify.ts";
import { cancelCause, markCause } from "../../lib/paint-timing.ts";
import { NO_TARGET, projectTarget, type Target } from "../../lib/target.ts";
import { clipLock } from "./video-lock.ts";

export type ClipEditing = ReturnType<typeof useClipEditing>;

export interface LayerPick {
  sceneId: string;
  layerId: string;
  revision: string;
}

export function useClipEditing(
  item: ItemDetail | undefined,
  film: LiveFilm | undefined,
  video: Footage | undefined,
  blocked: boolean,
  commit: (next: LiveComposition) => void,
) {
  // What the board shows an edit as it begins: a save made from it names that incarnation, so an
  // edit still in flight when a video is replaced under the same id cannot land on the replacement.
  const owner = item ? (item.doc.created ?? "") : undefined;

  const doc = useMemo(
    () => (film && owner !== undefined ? { ...film, owner } : film),
    [film, owner],
  );

  const file = useMemo(
    () => (video && owner !== undefined ? { ...video, owner } : video),
    [video, owner],
  );

  const { render: t } = useMessages();
  const session = useEditorSession();
  const { player } = session;
  const lock = clipLock(session);
  const pending = useSyncExternalStore(lock.subscribe, lock.pending, lock.pending);

  const [preview, setPreview] = useState<{
    doc: LiveFilm;
    raw: string | undefined;
    original: Target;
    projected: Target;
  }>();

  const [selection] = useSessionField("target");
  // The owner belongs in the key: a replacement can keep the file's name and stamp, and the film
  // opened for the video before it must not be edited as the one on screen now.
  const raw = file && JSON.stringify([file.id, file.name, file.stamp, file.owner]);
  const ready = useRef<{ key: string; opening: Promise<LiveFilm> } | undefined>(undefined);
  useEffect(() => {
    if (
      !raw ||
      !file ||
      blocked ||
      (selection.start === undefined && !selection.region) ||
      ready.current?.key === raw
    )
      return;
    const opening = openFootage(file);
    ready.current = { key: raw, opening };
    void opening.catch(() => {
      if (ready.current?.opening === opening) ready.current = undefined;
    });
  }, [raw, file, blocked, selection.start, selection.region]);
  const [picked, pick] = useState<LayerPick>();
  const canEdit = !!(file || doc) && !blocked && !pending;

  function open(source: Footage) {
    return ready.current && ready.current.key === raw ? ready.current.opening : openFootage(source);
  }

  const prepare: PrepareFootage | undefined =
    file &&
    canEdit &&
    !item?.sequence &&
    !item?.doc.format &&
    (selection.start !== undefined || selection.region)
      ? async () => {
          if (lock.pending()) throw new Error(t.stale);

          try {
            lock.set(true);
            player.pause();
            const media = session.get("media");
            const base = await open(file);

            if (session.get("media") !== media || session.get("target") !== selection)
              throw new Error(t.stale);
            const saved = await startFilm(base, file.name);

            if (!saved) throw new Error(t.stale);

            if (session.get("media") === media) session.set("media", saved.film.output);
            commit(saved);

            return { media: saved.film.output, revision: saved.revision };
          } catch (error) {
            ready.current = undefined;

            if (error instanceof StaleWrite) throw new Error(t.stale, { cause: error });
            throw error;
          } finally {
            lock.set(false);
          }
        }
      : undefined;

  async function run(make: (film: Composition) => ClipCommand) {
    if (!canEdit || lock.pending() || (!doc && !file)) return;
    markCause("edit");
    const target = session.get("target");
    const time = player.position;
    const media = session.get("media");

    try {
      lock.set(true);
      const made = doc && Result.try({ try: () => make(doc.film), catch: (error) => error });

      // A volume change moves no frame, so the playing film keeps playing through it.
      if (!made || Result.isFailure(made) || made.success.kind !== "volume") player.pause();
      const base = doc ?? (await open(file!));

      if (session.get("media") !== media || session.get("target") !== target) {
        cancelCause("edit");

        return;
      }

      const command = made ? Result.getOrThrow(made) : make(base.film);
      const result = previewCommand(base, command);

      if (Result.isFailure(result)) throw new Error(result.failure);
      const draft = result.success;
      const anchor = anchorSelection(base.film, target);

      const projected =
        command.kind === "delete"
          ? NO_TARGET
          : Option.isSome(anchor)
            ? projectTarget(target, draft.film, anchor.value)
            : target;

      if (file) player.seekOnLoad(positionAfter(base.film, draft.film, time));
      setPreview({
        doc: { ...draft, changes: changedRanges(base.film, draft.film) },
        raw,
        original: target,
        projected,
      });
      const saved = await saveCommand(base, command, file?.name);

      if (!saved) return;

      const current = session.get("target");

      if ((current === target || current.lost) && command.kind === "delete") {
        const at = secondsAt(
          saved.film.fps,
          Math.min(command.range.from, totalFrames(saved.film) - 1),
        );

        session.set("target", NO_TARGET);
        player.setLoop(undefined);
        player.seek(at);
      }

      if (file && (session.get("media") === file.name || !session.get("media"))) {
        session.set("media", saved.film.output);

        if (current === target) session.set("target", projected);
      }

      if (picked && command.kind !== "removeLayer") pick({ ...picked, revision: saved.revision });
      commit(saved);
    } catch (error) {
      cancelCause("edit");

      if (file && session.get("media") === media) {
        ready.current = undefined;
        player.seekOnLoad(time);
      }

      if (error instanceof StaleWrite) toast.warning(t.stale, STALE_WRITE_TOAST);
      else sendFailed(error);
    } finally {
      lock.set(false);
      setPreview(undefined);
    }
  }

  const sources = item
    ? [
        ...item.references
          .filter((r) => !r.dir && /\.(mp4|webm|m4v|mov)$/i.test(r.path))
          .map((r) => ({ path: r.path, name: r.name })),
        ...item.media
          .filter((m) => m.kind === "video" && m.name !== doc?.film.output)
          .map((m) => ({ path: m.name, name: m.name })),
      ]
    : [];

  const active =
    preview && (raw ? preview.raw === raw : doc?.revision === preview.doc.revision)
      ? preview
      : undefined;

  return {
    doc,
    file,
    canEdit,
    prepare,
    pending,
    sources,
    pick,
    picked: doc?.revision === picked?.revision && !blocked ? picked : undefined,
    display: active?.doc ?? doc,
    target: active?.original === selection ? active.projected : selection,
    apply: (make: (film: Composition) => ClipCommand) => void run(make),
  };
}
