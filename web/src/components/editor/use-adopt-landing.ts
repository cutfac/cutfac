import { Option } from "effect";
import { useEffect, useRef } from "react";

import type { Composition } from "../../../../src/core/composition.ts";
import type { Feedback, ItemDetail, Media } from "../../api.ts";
import { adoptedSpan, type AdoptedSpan } from "../../lib/adopt.ts";
import { productionLineage } from "../../lib/cut-lineage.ts";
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
  readonly seen: Set<string>;
  readonly armed: Set<string>;
}

const isAdopt = (feedback: Feedback) =>
  feedback.creative?.kind === "produce" && feedback.creative.adopt !== undefined;

/**
 * When an adopt request sent or running during this session finishes and the film has its cuts,
 * selects their span and plays from its start, once per request. Old finished requests on load
 * never move the editor.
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

    if (previous === undefined || previous.identity !== identity) {
      const seen = new Set<string>();
      const armed = new Set<string>();

      for (const feedback of item.doc.feedback) {
        if (!isAdopt(feedback)) continue;
        seen.add(feedback.id);

        if (feedback.run?.status !== "done") armed.add(feedback.id);
      }

      tracked.current = { identity, seen, armed };

      return;
    }

    const current = previous;

    for (const feedback of item.doc.feedback) {
      if (!isAdopt(feedback) || current.seen.has(feedback.id)) continue;
      current.seen.add(feedback.id);
      current.armed.add(feedback.id);
    }

    if (previewing || editing || film === undefined) return;

    const madeBy = productionLineage(item.doc.feedback, item.history, film)[0]?.feedback.id;

    const madeIndex =
      madeBy === undefined ? -1 : item.doc.feedback.findIndex((feedback) => feedback.id === madeBy);

    const ready: Array<{ feedback: Feedback; span: AdoptedSpan }> = [];

    for (let index = 0; index < item.doc.feedback.length; index++) {
      const feedback = item.doc.feedback[index]!;

      if (!isAdopt(feedback) || !current.armed.has(feedback.id)) continue;
      const status = feedback.run?.status;

      if (status === "failed" || status === "stopped") {
        current.armed.delete(feedback.id);
        continue;
      }

      if (status !== "done") continue;

      if (madeIndex > index) {
        current.armed.delete(feedback.id);
        continue;
      }

      if (madeIndex !== index) continue;
      const span = Option.getOrUndefined(adoptedSpan(film, feedback.creative?.adopt?.shots ?? []));

      if (span !== undefined) ready.push({ feedback, span });
    }

    const landing = ready.at(-1);

    if (landing === undefined) return;

    for (const feedback of item.doc.feedback) {
      if (!current.armed.has(feedback.id)) continue;
      current.armed.delete(feedback.id);

      if (feedback.id === landing.feedback.id) break;
    }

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
