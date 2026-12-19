import { Option } from "effect";
import { CheckIcon } from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import type { Feedback, ItemDetail, Variant } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { useEditorSession } from "../../lib/editor-session.ts";
import { ORIGINAL, savedVersions, versionInUse } from "../../lib/requests.ts";
import { targetOf } from "../../lib/target.ts";
import { spanText, takenPart } from "../../lib/version-part.ts";
import { VersionsDialog } from "./compare-dialog.tsx";
import { replacesLaterEdits } from "./preview-banner.tsx";
import type { RequestActions } from "./request-actions.ts";
import { PartPanel } from "./version-part-panel.tsx";
import { useVersionPart } from "./version-part.tsx";

/** Put a version in the media, or the original back; resolves once it is there. */
export type ChooseVersion = (choice: Variant | typeof ORIGINAL) => Promise<void>;

/**
 * A request's versions as one row: a click puts that one in the video, and the one showing stays
 * marked. Every switch can be undone, so trying one costs nothing; side by side is a click away.
 */
export function VersionSwitcher({
  item,
  feedback,
  actions,
  onOpen,
  onChoose,
  children,
}: {
  item: ItemDetail;
  feedback: Feedback;
  actions: Pick<RequestActions, "film" | "previewPart" | "applyPart">;
  onOpen: () => void;
  onChoose: ChooseVersion;
  /** More to do with the request, beside comparing side by side. */
  children?: ReactNode;
}) {
  const t = useMessages();
  const session = useEditorSession();
  const editing = useSyncExternalStore(session.subscribe, session.editing);
  const [applying, setApplying] = useState<string | undefined>(undefined);
  const versions = savedVersions(feedback);
  const part = useVersionPart(feedback, actions);
  const inUse = applying ?? Option.getOrUndefined(versionInUse(feedback));
  // A request for new media had nothing before it to go back to.
  const original = feedback.context?.before !== undefined;
  const taken = takenPart(feedback);
  const picked = Option.isSome(taken) ? feedback.variants?.picked : undefined;

  const partialSpan = Option.match(taken, {
    onNone: () => undefined,
    onSome: (value) => (value === "unknown" ? undefined : spanText(t, value.start, value.end)),
  });

  const target = targetOf(feedback, actions.film);

  const requestSpan =
    target.lost === true || target.start === undefined || target.end === undefined
      ? undefined
      : spanText(t, target.start, target.end);

  const loadingId = part.state.status === "loading" ? part.state.variantId : undefined;
  const partBusy = part.state.status === "choosing" && part.state.busy;
  const mediaName = feedback.variants?.media ?? feedback.media;
  const head = mediaName === undefined ? undefined : item.history.heads[mediaName];

  const headVersion =
    head === undefined
      ? undefined
      : item.history.versions.find((entry) => entry.id === head.version);

  const overwrites = replacesLaterEdits(feedback, headVersion?.revision);

  const partial =
    requestSpan === undefined || item.running
      ? undefined
      : {
          span: requestSpan,
          disabled: editing || applying !== undefined || loadingId !== undefined || partBusy,
          hint: loadingId !== undefined || partBusy ? t.versions.part.busy : undefined,
          take: (variant: Variant) => part.take(variant),
        };

  const select = (choice: Variant | typeof ORIGINAL) => {
    const id = choice === ORIGINAL ? ORIGINAL : choice.id;

    part.reset();
    setApplying(id);
    void onChoose(choice).finally(() => setApplying(undefined));
  };

  const choose = (id: string | undefined) => {
    if (id === undefined) {
      const variant = picked === undefined ? undefined : versions.find((v) => v.label === picked);

      if (variant !== undefined) select(variant);

      return;
    }

    if (id === inUse) return;

    const choice = id === ORIGINAL ? ORIGINAL : versions.find((v) => v.id === id);

    if (choice === undefined) return;

    select(choice);
  };

  const labelOf = (variant: Variant) =>
    picked === variant.label ? t.versions.part.label(variant.label, partialSpan) : variant.label;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <ToggleGroup
        orientation="vertical"
        variant="row"
        size="row"
        spacing={0.5}
        aria-label={t.versions.title}
        disabled={applying !== undefined}
        value={inUse === undefined ? [] : [inUse]}
        onValueChange={([id]) => choose(id)}
        className="w-full"
      >
        {original ? (
          <ToggleGroupItem value={ORIGINAL}>
            <Mark />
            <span className="min-w-0 flex-1 text-pretty">{t.versions.original}</span>
            {applying === ORIGINAL ? <Spinner /> : null}
          </ToggleGroupItem>
        ) : null}
        {versions.map((variant) => (
          <div key={variant.id} className="flex min-w-0 items-center gap-1.5">
            <ToggleGroupItem value={variant.id} className="min-w-0 flex-1">
              <Mark />
              <span className="min-w-0 flex-1 text-pretty">{labelOf(variant)}</span>
              {applying === variant.id ? <Spinner /> : null}
            </ToggleGroupItem>
            {variant.revision !== undefined && !item.running && requestSpan !== undefined ? (
              <Button
                variant="ghost"
                pill
                size="xs"
                title={t.versions.part.onlyHint}
                disabled={editing || applying !== undefined || loadingId !== undefined || partBusy}
                onClick={() => part.take(variant)}
              >
                {loadingId === variant.id ? <Spinner data-icon="inline-start" /> : null}
                {t.versions.part.only(requestSpan)}
              </Button>
            ) : null}
          </div>
        ))}
      </ToggleGroup>
      <PartPanel part={part} />
      <div className="flex flex-wrap items-center gap-1.5">
        <VersionsDialog
          item={item}
          feedback={feedback}
          onOpen={onOpen}
          onChoose={onChoose}
          partial={partial}
          overwrites={overwrites}
        />
        {children}
      </div>
    </div>
  );
}

function Mark() {
  return (
    <span className="grid size-4 shrink-0 place-items-center rounded-full ring-1 ring-foreground/25 transition-colors group-aria-pressed/toggle:bg-brand group-aria-pressed/toggle:ring-brand">
      <CheckIcon className="size-3 text-brand-foreground opacity-0 transition-opacity group-aria-pressed/toggle:opacity-100" />
    </span>
  );
}
