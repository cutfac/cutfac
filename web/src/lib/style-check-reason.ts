import type { ShotCheck } from "../../../src/core/styleCheckSchema.ts";
import type { stripEn } from "../i18n/strip-en.ts";

type LayerCheck = ShotCheck["layers"][number];

type Box = LayerCheck["planned"];

type Issue = LayerCheck["issues"][number];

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

interface Group {
  readonly kind: Issue;
  readonly layers: Set<string>;
  readonly px: number | undefined;
  readonly planned: string | undefined;
  readonly actual: string | undefined;
}

const NONE = { px: undefined, planned: undefined, actual: undefined } as const;

export function styleCheckReason(check: ShotCheck, order: readonly string[], t: StripMessages) {
  const rank = (name: string) => {
    const index = order.indexOf(name);

    return index === -1 ? order.length : index;
  };

  const groups = new Map<string, Group>();
  const keys: string[] = [];

  const record = (
    key: string,
    kind: Issue,
    layer: string,
    details: Pick<Group, "px" | "planned" | "actual"> = NONE,
  ) => {
    const existing = groups.get(key);

    if (existing !== undefined) {
      existing.layers.add(layer);

      return;
    }

    groups.set(key, { kind, layers: new Set([layer]), ...details });
    keys.push(key);
  };

  const layers = check.layers.toSorted((a, b) => rank(a.layer) - rank(b.layer));

  for (const layer of layers) {
    for (const issue of layer.issues) {
      switch (issue) {
        case "missing":
        case "hidden":
        case "replaced":
          record(issue, issue, layer.layer);
          break;
        case "moved": {
          if (layer.actual === undefined) {
            record("moved", "moved", layer.layer);
            break;
          }

          const distance = centerDistance(layer.planned, layer.actual);
          const px = distance > 0 ? distance : undefined;

          record(px === undefined ? "moved" : `moved:${px}`, "moved", layer.layer, { ...NONE, px });
          break;
        }

        case "resized": {
          let planned: string | undefined;
          let actual: string | undefined;

          if (layer.actual !== undefined) {
            const detailed = aspectChanged(layer.planned, layer.actual);
            const before = sizeText(layer.planned, detailed);
            const after = sizeText(layer.actual, detailed);

            if (before !== after) {
              planned = before;
              actual = after;
            }
          }

          record(
            planned === undefined || actual === undefined
              ? "resized"
              : `resized:${planned}:${actual}`,
            "resized",
            layer.layer,
            { ...NONE, planned, actual },
          );
          break;
        }

        case "apart":
          for (const id of [layer.layer, ...(layer.apartFrom ?? [])]) record("apart", "apart", id);
          break;
      }
    }
  }

  const phrases = keys.flatMap((key) => {
    const group = groups.get(key);

    if (group === undefined) return [];

    const count = group.layers.size;

    switch (group.kind) {
      case "missing":
        return [t.missingLayer(count)];
      case "hidden":
        return [t.hiddenLayer(count)];
      case "replaced":
        return [t.replacedLayer(count)];
      case "moved":
        return [group.px === undefined ? t.movedLayer(count) : t.movedReason(count, group.px)];
      case "resized":
        return [
          group.planned !== undefined && group.actual !== undefined
            ? t.resizedReason(count, group.planned, group.actual)
            : t.resizedLayer(count),
        ];
      case "apart":
        return [t.apart(count)];
    }
  });

  if (phrases.length <= MAX_REASONS) return phrases.join(", ");

  return `${phrases.slice(0, MAX_REASONS).join(", ")} ${t.moreReasons(phrases.length - MAX_REASONS)}`;
}
