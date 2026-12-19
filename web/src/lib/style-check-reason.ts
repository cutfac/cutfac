import { Match } from "effect";

import type { ShotCheck } from "../../../src/core/styleCheckSchema.ts";
import type { stripEn } from "../i18n/strip-en.ts";

type LayerCheck = ShotCheck["layers"][number];

type Box = LayerCheck["planned"];

type StripMessages = typeof stripEn;

const MAX_REASONS = 2;

const ratio = (width: number, height: number) => (width <= 0 || height <= 0 ? 0 : width / height);

const aspectChanged = (planned: Box, actual: Box) => {
  const before = ratio(planned.width, planned.height);
  const after = ratio(actual.width, actual.height);

  return Math.abs(after - before) > Math.max(before, after) * 0.05;
};

const sizeText = (box: Box, detailed: boolean) =>
  detailed ? `${Math.round(box.width)}×${Math.round(box.height)}px` : `${Math.round(box.width)}px`;

const centerDistance = (planned: Box, actual: Box) =>
  Math.round(Math.hypot(actual.x - planned.x, actual.y - planned.y));

export function styleCheckReason(check: ShotCheck, order: readonly string[], t: StripMessages) {
  const phrases: string[] = [];

  const add = (phrase: string) => {
    if (!phrases.includes(phrase)) phrases.push(phrase);
  };

  const rank = (name: string) => {
    const index = order.indexOf(name);

    return index === -1 ? order.length : index;
  };

  for (const layer of check.layers) {
    for (const issue of layer.issues) {
      add(
        Match.value(issue).pipe(
          Match.when("missing", () => t.missingLayer(layer.layer)),
          Match.when("hidden", () => t.hiddenLayer(layer.layer)),
          Match.when("replaced", () => t.replacedLayer(layer.layer)),
          Match.when("moved", () => {
            if (layer.actual === undefined) return t.movedLayer(layer.layer);
            const distance = centerDistance(layer.planned, layer.actual);

            return distance > 0 ? t.movedReason(layer.layer, distance) : t.movedLayer(layer.layer);
          }),
          Match.when("resized", () => {
            if (layer.actual === undefined) return t.resizedLayer(layer.layer);
            const detailed = aspectChanged(layer.planned, layer.actual);
            const planned = sizeText(layer.planned, detailed);
            const actual = sizeText(layer.actual, detailed);

            return planned === actual
              ? t.resizedLayer(layer.layer)
              : t.resizedReason(layer.layer, planned, actual);
          }),
          Match.when("apart", () =>
            t.apart(
              [layer.layer, ...(layer.apartFrom ?? [])]
                .toSorted((a, b) => rank(a) - rank(b))
                .join("·"),
            ),
          ),
          Match.exhaustive,
        ),
      );
    }
  }

  if (phrases.length <= MAX_REASONS) return phrases.join(", ");

  return `${phrases.slice(0, MAX_REASONS).join(", ")} ${t.moreReasons(phrases.length - MAX_REASONS)}`;
}
