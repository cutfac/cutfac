import { Option } from "effect";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { secondsAt } from "../../../../src/core/composition.ts";
import type { PartItem, PartPreview } from "../../../../src/core/variantMergeSchema.ts";
import { useMessages, type Messages } from "../../i18n/index.ts";
import { cutInside, secondsText } from "../../lib/version-part.ts";
import type { VersionPart } from "./version-part.tsx";

type Ready = Extract<PartPreview, { status: "ready" }>;

export function spanText(t: Messages, from: number, until: number): string {
  const start = secondsText(from);
  const end = secondsText(until);

  return t.versions.part.span(start.text, end.text, start.clock || end.clock);
}

export function timeText(t: Messages, seconds: number): string {
  const value = secondsText(seconds);

  return t.versions.part.at(value.text, value.clock);
}

function previewSpan(t: Messages, preview: Ready): string {
  const fps = preview.film.film.fps;
  const ranges = preview.changes.length > 0 ? preview.changes : [preview.range];

  return ranges
    .map((range) => {
      const start = secondsText(secondsAt(fps, range.from));
      const end = secondsText(secondsAt(fps, range.until));

      return t.versions.part.span(start.text, end.text, start.clock || end.clock);
    })
    .join(", ");
}

const partName = (t: Messages, item: PartItem) =>
  item.part === "layer"
    ? t.versions.part.layers[item.layer?.kind ?? "text"]
    : t.versions.part.parts[item.part];

export function PartPanel({ part }: { part: VersionPart }) {
  const t = useMessages();
  const { state } = part;

  if (state.status === "idle" || state.status === "loading") return null;

  if (state.status === "blocked")
    return <p className="text-xs text-muted-foreground">{t.versions.part.blocked[state.reason]}</p>;

  const { preview, choices, split, busy } = state;
  const fps = preview.film.film.fps;
  const span = previewSpan(t, preview);
  const splitFrame = preview.cuts[0];
  const splitTime = splitFrame === undefined ? undefined : timeText(t, secondsAt(fps, splitFrame));
  const conflict = preview.items.some((item) => item.kind === "conflict");

  return (
    <div className="flex flex-col gap-2 text-sm">
      <p>{t.versions.part.taking(state.variant.label, span)}</p>
      {preview.items.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {conflict ? t.versions.part.overlap : t.versions.part.beyond}
        </p>
      ) : null}
      {state.note === "changed" ? (
        <p className="text-xs text-muted-foreground">{t.versions.part.changed}</p>
      ) : null}
      {split && splitTime !== undefined ? (
        <p className="text-xs text-muted-foreground">{t.versions.part.splitting(splitTime)}</p>
      ) : null}
      {preview.items.map((item) => {
        const choice = choices[item.id] ?? item.choice;

        const mine =
          item.mine === undefined
            ? undefined
            : spanText(t, secondsAt(fps, item.mine.from), secondsAt(fps, item.mine.until));

        const cutTime = split
          ? undefined
          : Option.match(cutInside(item, preview.cuts), {
              onNone: () => undefined,
              onSome: (frame) => timeText(t, secondsAt(fps, frame)),
            });

        const name = partName(t, item);

        return (
          <div key={item.id} className="flex min-w-0 flex-col gap-1.5 rounded-2xl bg-muted/50 p-2">
            <p>
              <span className="tabular-nums">
                {mine === undefined ? name : `${mine} · ${name}`}
              </span>
            </p>
            {item.layer?.kind === "text" && item.layer.mine !== item.layer.theirs ? (
              <p className="text-xs whitespace-pre-line text-muted-foreground">
                {t.versions.part.texts(item.layer.mine ?? "", item.layer.theirs ?? "")}
              </p>
            ) : null}
            {item.kind === "edge" ? (
              <p className="text-xs text-muted-foreground">{t.versions.part.edge}</p>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5">
              <ToggleGroup
                variant="choice"
                size="sm"
                spacing={1}
                disabled={busy}
                value={[choice]}
                onValueChange={([side]) => {
                  if (side === "mine" || side === "theirs") part.choose(item.id, side);
                }}
              >
                <ToggleGroupItem value="mine">{t.versions.part.keepMine}</ToggleGroupItem>
                <ToggleGroupItem value="theirs">{t.versions.part.useVersion}</ToggleGroupItem>
              </ToggleGroup>
              {cutTime === undefined ? null : (
                <Button variant="soft" pill size="xs" disabled={busy} onClick={() => part.split()}>
                  {t.versions.part.splitApply(cutTime)}
                </Button>
              )}
            </div>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button pill size="xs" disabled={busy} onClick={() => part.apply()}>
          {busy ? <Spinner data-icon="inline-start" /> : null}
          {t.versions.part.apply}
        </Button>
        <Button variant="ghost" pill size="xs" disabled={busy} onClick={() => part.cancel()}>
          {t.versions.part.cancel}
        </Button>
      </div>
    </div>
  );
}
