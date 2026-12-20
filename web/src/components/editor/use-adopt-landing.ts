import { useEffect, useRef } from "react";

import type { Composition } from "../../../../src/core/composition.ts";
import type { Feedback, ItemDetail, Media } from "../../api.ts";
import {
  adoptLanding,
  initialAdoptTracking,
  nextAdoptTracking,
  type AdoptedSpan,
  type AdoptTracking,
} from "../../lib/adopt.ts";
import type { Player } from "../../lib/player.ts";
import { NO_TARGET, withRange, type Target } from "../../lib/target.ts";

interface AdoptLandingOptions {
  readonly item: ItemDetail | undefined;
  readonly film: Composition | undefined;
  readonly previewing: boolean;
  readonly editing: boolean;
  readonly player: Player;
  readonly media: Media | undefined;
  readonly setMediaName: (name: string) => void;
  readonly point: (change: (current: Target) => Target) => void;
  readonly setLoop: (change: boolean) => void;
}

interface Tracked {
  readonly identity: string;
  readonly tracking: AdoptTracking;
}

/**
 * When an adopt request sent or running while the editor is open finishes and the film has its
 * cuts, selects their span and plays from its start, once per request. Old finished requests on
 * load never move the editor.
 */
export function useAdoptLanding({
  item,
  film,
  previewing,
  editing,
  player,
  media,
  setMediaName,
  point,
  setLoop,
}: AdoptLandingOptions) {
  const tracked = useRef<Tracked | undefined>(undefined);

  useEffect(() => {
    if (item === undefined) return;
    const identity = `${item.id}\u0000${item.doc.created ?? ""}`;
    const previous = tracked.current;

    const tracking =
      previous === undefined || previous.identity !== identity
        ? initialAdoptTracking(item.doc.feedback)
        : nextAdoptTracking(previous.tracking, item.doc.feedback);

    tracked.current = { identity, tracking };

    if (previewing || editing || film === undefined || tracking.armed.size === 0) return;

    const armed = new Set(tracking.armed);
    const ready: Array<{ feedback: Feedback; span: AdoptedSpan }> = [];

    for (const feedback of item.doc.feedback) {
      if (!armed.has(feedback.id)) continue;
      const landing = adoptLanding(feedback, item.doc.feedback, item.history, film);

      if (landing.kind === "drop") {
        armed.delete(feedback.id);
        continue;
      }

      if (landing.kind === "wait") continue;
      ready.push({ feedback, span: landing.span });
    }

    const landing = ready.at(-1);

    if (landing === undefined) {
      tracked.current = { identity, tracking: { seen: tracking.seen, armed } };

      return;
    }

    const landingIndex = item.doc.feedback.findIndex(
      (feedback) => feedback.id === landing.feedback.id,
    );

    for (let index = 0; index <= landingIndex; index++) armed.delete(item.doc.feedback[index]!.id);
    tracked.current = { identity, tracking: { seen: tracking.seen, armed } };

    const { start, end } = landing.span;
    const fps = film.fps.num / film.fps.den;

    point(() => withRange(NO_TARGET, start, end, fps));
    setLoop(true);
    player.setLoop({ start, end });

    if (media?.name !== film.output) {
      setMediaName(film.output);
      player.seekOnLoad(start, true);

      return;
    }

    player.playFrom(start);
  }, [editing, film, item, media, player, point, previewing, setLoop, setMediaName]);
}
