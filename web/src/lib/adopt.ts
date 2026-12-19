import { Option } from "effect";

import type { AdoptionPreview } from "../../../src/core/adoptionSchema.ts";
import type { Composition } from "../../../src/core/composition.ts";
import type { Shot } from "../../../src/core/storyboard.ts";
import type { adoptEn } from "../i18n/adopt-en.ts";
import { formatTime } from "./time.ts";

export type AdoptMessages = typeof adoptEn;

export const ADOPTION_CONFLICT = "The video changed since you checked. Check the cuts again.";

export function ranges(numbers: readonly number[]): string {
  const sorted = [...new Set(numbers)].toSorted((a, b) => a - b);
  const labels: string[] = [];
  let start: number | undefined;
  let end = 0;

  for (const number of sorted) {
    if (start === undefined) {
      start = number;
      end = number;
      continue;
    }

    if (number === end + 1) {
      end = number;
      continue;
    }

    labels.push(start === end ? String(start) : `${start}–${end}`);
    start = number;
    end = number;
  }

  if (start !== undefined) labels.push(start === end ? String(start) : `${start}–${end}`);

  return labels.join(", ");
}

const secondsText = (seconds: number) => String(Number(seconds.toFixed(2)));

const clock = (seconds: number) => formatTime(seconds).replace(/\.0$/, "");

/**
 * The selected cuts of the active row that can be applied to the live film, in row order. Some
 * when the film has a scene for at least one selected cut; none when no live film exists, nothing
 * is selected, or no selected cut plays in the film.
 */
export function adoptableCuts(
  shots: readonly Pick<Shot, "id">[],
  selection: { readonly selected: readonly number[] } | undefined,
  film: Composition | undefined,
): Option.Option<readonly [string, ...string[]]> {
  if (selection === undefined || film === undefined) return Option.none();
  const ids: string[] = [];

  for (const number of selection.selected) {
    const id = shots[number - 1]?.id;

    if (id === undefined) return Option.none();

    if (!ids.includes(id)) ids.push(id);
  }

  const [first, ...rest] = ids;

  if (first === undefined) return Option.none();
  const scenes = new Set(film.scenes.map((scene) => scene.id));

  return ids.some((id) => scenes.has(id)) ? Option.some([first, ...rest]) : Option.none();
}

export function adoptSummary(preview: AdoptionPreview, t: AdoptMessages): string {
  const { cuts } = preview;

  if (cuts.length === 0) return "";
  const cutNumbers = ranges(cuts.map((cut) => cut.number));
  const sceneNumbers = ranges(cuts.map((cut) => cut.scene));
  const start = Math.min(...cuts.map((cut) => cut.start));
  const end = Math.max(...cuts.map((cut) => cut.end));

  return t.summary(cutNumbers, sceneNumbers, `${clock(start)}–${clock(end)}`, cuts.length > 1);
}

/** What applying the preview will change, in plain words, in the order to show it. */
export function adoptWarnings(preview: AdoptionPreview, t: AdoptMessages): string[] {
  const lines: string[] = [];
  const { shift } = preview;
  const amount = secondsText(Math.abs(shift));
  const moved = ranges(preview.moved);
  let timing: string | undefined;

  if (amount === "0") {
    if (moved !== "") timing = t.moved(moved, new Set(preview.moved).size > 1);
  } else {
    const firstScene = Math.min(...preview.cuts.map((cut) => cut.scene));
    const subject = firstScene === 1 ? t.opening : t.video;

    if (shift > 0)
      timing = moved === "" ? t.longer(subject, amount) : t.longerMoved(subject, amount, moved);
    else
      timing = moved === "" ? t.shorter(subject, amount) : t.shorterMoved(subject, amount, moved);
  }

  if (timing !== undefined) {
    lines.push(timing);

    if (preview.sound) lines.push(t.sound);
  }

  const scenesByShot = new Map(preview.cuts.map((cut) => [cut.shot, cut.scene]));

  const touched = [
    ...new Set(
      preview.touched.flatMap((shot) => {
        const scene = scenesByShot.get(shot);

        return scene === undefined ? [] : [scene];
      }),
    ),
  ];

  if (touched.length > 0) lines.push(t.touched(ranges(touched), touched.length > 1));

  const missing = preview.blocked
    .filter((block) => block.reason === "missing")
    .map((block) => block.number);

  if (missing.length > 0) lines.push(t.missing(ranges(missing), new Set(missing).size > 1));

  const pieces = preview.blocked
    .filter((block) => block.reason === "pieces")
    .map((block) => block.number);

  if (pieces.length > 0) lines.push(t.pieces(ranges(pieces), new Set(pieces).size > 1));

  return lines;
}

/** The request shown in chat for applying these cuts to the video. */
export function adoptBody(
  shots: readonly Pick<Shot, "id">[],
  ids: readonly string[],
  t: AdoptMessages,
): string {
  const numbers = ids.flatMap((id) => {
    const index = shots.findIndex((shot) => shot.id === id);

    return index < 0 ? [] : [index + 1];
  });

  return t.body(ranges(numbers));
}
