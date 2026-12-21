import { Option } from "effect";

import { secondsAt, timeline, type Composition } from "../../../src/core/composition.ts";
import type { FilmRowShot } from "../../../src/core/filmRowSchema.ts";
import type { Shot } from "../../../src/core/storyboard.ts";
import type {
  ShotCheck,
  StyleCheckDoc,
  StyleCheckView,
} from "../../../src/core/styleCheckSchema.ts";
import { frameInFilm } from "../../../src/core/styleFrameCheck.ts";
import { cutRatio } from "../components/editor/figures/figure-targets.ts";
import type { Production } from "./cut-lineage.ts";
import { cutMap, pieceOf, type CutMapSegment } from "./cut-map.ts";

export type FilmRowCheck = StyleCheckView | StyleCheckDoc;

export type SceneName = (number: number) => string;

const englishSceneName: SceneName = (number) => `Scene ${number}`;

// Pinned stills round their dimensions to even pixels.
const ASPECT_TOLERANCE = 0.005;

function checksOf(check: FilmRowCheck | null | undefined): ReadonlyArray<ShotCheck> {
  if (check === null || check === undefined) return [];

  if ("current" in check) return [...check.current, ...(check.saved?.shots ?? [])];

  return check.shots;
}

function segmentIndex(segments: readonly CutMapSegment[], at: number): number {
  const found = segments.findIndex((segment) => at >= segment.from && at < segment.until);

  return found < 0 ? segments.length - 1 : found;
}

function copiedText(shot: Shot, purpose: string) {
  return {
    sketch: shot.sketch,
    ...(shot.drawing !== undefined && { drawing: shot.drawing }),
    visual: shot.visual,
    line: shot.line,
    purpose,
  };
}

function middleFrame(from: number, frames: number): number {
  return from + Math.floor((frames - 1) / 2);
}

/**
 * One cut per scene of the current film, ready to send to the film-row route: production text via
 * the cut map, extra scenes from their captions, and the style check's representative frame (else
 * the scene's middle frame) for the still.
 */
export function filmRowShots(
  film: Composition,
  production: Production,
  styleCheck?: FilmRowCheck | null,
  sceneName: SceneName = englishSceneName,
): FilmRowShot[] {
  const segments = cutMap(film, production.plan).segments;
  const checks = checksOf(styleCheck);
  const ratio = film.width / film.height;

  return timeline(film).map(({ scene, from, until }, index) => {
    const start = secondsAt(film.fps, from);
    const end = secondsAt(film.fps, until);
    const at = segmentIndex(segments, (start + end) / 2);
    const segment = segments[at];
    const shot = segment !== undefined && segment.kind !== "extra" ? segment.shot : undefined;
    const shotId = shot?.id;

    const checked =
      shotId === undefined ? undefined : checks.find((entry) => entry.shot === shotId);

    const placed =
      shotId === undefined || checked === undefined
        ? undefined
        : Option.getOrUndefined(frameInFilm(film, shotId, checked.frame));

    const frame =
      placed !== undefined && placed.timeline >= from && placed.timeline < until
        ? placed.timeline
        : middleFrame(from, scene.frames);

    const base = { scene: scene.id, frame };

    if (segment === undefined || segment.kind === "extra") {
      const captions = scene.layers.flatMap((layer) => (layer.kind === "text" ? [layer.text] : []));
      const text = captions.join(" ").trim();

      return {
        ...base,
        sketch: "",
        visual: text === "" ? sceneName(index + 1) : text,
        line: text,
        purpose: "",
      };
    }

    if (segment.kind === "cut") {
      const { id, figures } = segment.shot;
      // The cut map joins adjacent split scenes into one segment.
      const whole = segment.from === start && segment.until === end;
      const sameAspect = Math.abs(cutRatio(segment.shot) / ratio - 1) <= ASPECT_TOLERANCE;

      return {
        ...base,
        ...copiedText(segment.shot, segment.shot.purpose),
        ...(whole && sameAspect && figures !== undefined && { figures }),
        ...(id !== undefined && id === scene.id && { artworkFrom: id }),
      };
    }

    const piece = pieceOf(segments, at);

    return {
      ...base,
      ...copiedText(
        segment.shot,
        piece === undefined
          ? segment.shot.purpose
          : `${segment.shot.purpose} (${piece.index}/${piece.count})`,
      ),
    };
  });
}
