import { useEffect, useState } from "react";
import { toast } from "sonner";

import type { Composition } from "../../../../src/core/composition.ts";
import type { Feedback, FollowUp, Media } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import type { Player } from "../../lib/player.ts";
import { anchorOf, NO_TARGET, targetOf, withoutRegion, type Target } from "../../lib/target.ts";

export function useSelection(
  player: Player,
  files: readonly Media[],
  media: Media | undefined,
  film: Composition | undefined,
  isDetached: () => boolean,
) {
  const t = useMessages().render;
  const [target, setTarget] = useSessionField("target");
  const [past, setGhost] = useState<FollowUp>();
  const ghost = past && targetOf(past, film);
  const [loop, setLoop] = useSessionField("loop");

  const [, setMediaName] = useSessionField("media");
  const session = useEditorSession();
  useEffect(() => {
    const { start, end } = target;

    player.setLoop(loop && start !== undefined && end !== undefined ? { start, end } : undefined);
  }, [player, loop, target]);

  /** Change what the next request points at, which stops showing a past one's outline. */
  const point = (change: (current: Target) => Target) => {
    setTarget(change);
    setGhost(undefined);
  };

  const clear = () => point(() => NO_TARGET);

  /**
   * Show `name` and put the playhead at `at`, waiting for the file to load if it is another. A
   * docked canvas closes for it; one in its own window stays beside the editor.
   */
  function goTo(name: string | undefined, at: number | undefined) {
    if (!isDetached()) session.follow(null);
    const next = files.find((entry) => entry.name === name);
    const switching = next !== undefined && next.name !== media?.name;

    if (switching) setMediaName(next.name);

    if (at === undefined || (next ?? media)?.kind !== "video") return;

    if (switching) player.seekOnLoad(at);
    else player.seek(at);
  }

  function retarget(next: Target, name?: string) {
    session.navigation.pick();
    goTo(name, anchorOf(next));
    point(() => next);
  }

  /** Show where a past request pointed: its media, its moment, its outline. */
  function show(feedback: FollowUp) {
    const shown = targetOf(feedback, film);

    if (shown.lost) {
      toast.warning(t.lostSelection);

      return;
    }

    session.navigation.pick();
    goTo(feedback.media, anchorOf(shown));
    setGhost(feedback);
  }

  function pick(name: string) {
    if (name === media?.name) return;

    player.pause();
    const first = film?.scenes.length === 1 ? film.scenes[0]?.video : undefined;

    const paired =
      first &&
      (first.offset ?? 0) === 0 &&
      ((media?.name === film?.output && name === first.src) ||
        (media?.name === first.src && name === film?.output));

    if (paired) player.seekOnLoad(player.getState().time);
    else clear();
    setMediaName(name);
  }

  function applied(feedback: Feedback) {
    goTo(feedback.media, undefined);
    const selected = targetOf(feedback, film);

    if (selected.lost) return clear();

    if (!film || media?.name !== film.output || !feedback.context?.beforeRevision) {
      player.seekOnLoad(anchorOf(selected) ?? 0, true);

      return;
    }

    const { start, end } = selected;
    const range = start !== undefined && end !== undefined ? { start, end } : undefined;
    point(() => withoutRegion(selected));
    setLoop(true);
    player.setLoop(range);
    player.playFrom(start ?? anchorOf(selected) ?? 0);
  }

  return { target, ghost, loop, setLoop, point, clear, retarget, show, pick, applied };
}
