import { EyeIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/** The revisions a request's film has been at, to tell edits made after it apart. */
export interface RequestRevisions {
  readonly context?:
    | {
        readonly beforeRevision?: string | undefined;
        readonly afterRevision?: string | undefined;
      }
    | undefined;
  readonly variants?:
    | {
        readonly saved: ReadonlyArray<{ readonly revision?: string | undefined }>;
      }
    | undefined;
}

/**
 * Whether picking a whole version would replace edits made after the request: the film is at a
 * revision other than the request's own before/after and saved versions.
 */
export function replacesLaterEdits(
  request: RequestRevisions,
  liveRevision: string | undefined,
): boolean {
  if (liveRevision === undefined) return false;
  const known = new Set<string>();
  const { beforeRevision, afterRevision } = request.context ?? {};

  if (beforeRevision !== undefined) known.add(beforeRevision);

  if (afterRevision !== undefined) known.add(afterRevision);

  for (const variant of request.variants?.saved ?? []) {
    if (variant.revision !== undefined) known.add(variant.revision);
  }

  return known.size > 0 && !known.has(liveRevision);
}

/** What a request card's merge preview shows in the editor's banner. */
export interface MergePreviewView {
  readonly label: string;
  readonly span: string;
  readonly busy: boolean;
}

export interface MergePreviewActions {
  readonly apply: () => void;
  readonly cancel: () => void;
}

export interface MergePreviewChannel {
  subscribe(listener: () => void): () => void;
  view(): MergePreviewView | undefined;
  apply(): void;
  cancel(): void;
  /** Shows this owner's merge preview; an idle card never clears another card's preview. */
  show(owner: symbol, view: MergePreviewView, actions: MergePreviewActions): void;
  hide(owner: symbol): void;
}

/** Connects a request card's merge preview to the editor's banner, whichever card is open. */
export function createMergePreviewChannel(): MergePreviewChannel {
  let owner: symbol | undefined;
  let view: MergePreviewView | undefined;
  let actions: MergePreviewActions | undefined;
  const listeners = new Set<() => void>();

  const same = (next: MergePreviewView) =>
    view !== undefined &&
    view.label === next.label &&
    view.span === next.span &&
    view.busy === next.busy;

  return {
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    view: () => view,
    apply: () => actions?.apply(),
    cancel: () => actions?.cancel(),
    show(nextOwner, nextView, nextActions) {
      actions = nextActions;
      owner = nextOwner;

      if (same(nextView)) return;

      view = nextView;

      for (const listener of listeners) listener();
    },
    hide(target) {
      if (owner !== target) return;

      owner = undefined;
      view = undefined;
      actions = undefined;

      for (const listener of listeners) listener();
    },
  };
}

const MergePreviewContext = createContext<MergePreviewChannel | undefined>(undefined);

export function MergePreviewProvider({ children }: { children: ReactNode }) {
  const [channel] = useState(createMergePreviewChannel);

  return <MergePreviewContext value={channel}>{children}</MergePreviewContext>;
}

const NO_SUBSCRIBE = () => () => undefined;

const NO_VIEW = (): MergePreviewView | undefined => undefined;

/** The open merge preview, if any, and its actions, for the editor's banner. */
export function useMergePreview() {
  const channel = useContext(MergePreviewContext);
  const view = useSyncExternalStore(channel?.subscribe ?? NO_SUBSCRIBE, channel?.view ?? NO_VIEW);

  return {
    view,
    apply: () => channel?.apply(),
    cancel: () => channel?.cancel(),
  };
}

/** Keeps the editor's banner on this card's merge preview while it is open. */
export function useMergePreviewNotice(
  view: MergePreviewView | undefined,
  apply: () => void,
  cancel: () => void,
) {
  const channel = useContext(MergePreviewContext);
  const [owner] = useState(() => Symbol("merge-preview"));

  useLayoutEffect(() => {
    if (channel === undefined) return;

    if (view === undefined) channel.hide(owner);
    else channel.show(owner, view, { apply, cancel });
  });

  useLayoutEffect(
    () => () => {
      channel?.hide(owner);
    },
    [channel, owner],
  );
}

export interface PreviewBannerAction {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean | undefined;
  /** Why the action can't run now, shown on hover. */
  readonly hint?: string | undefined;
  /** Shows a spinner beside the label while the action is on its way. */
  readonly pending?: boolean | undefined;
  readonly icon?: ReactNode;
}

interface PreviewBannerProps {
  /** The heading before the dot, such as "Previewing". */
  readonly previewing: string;
  /** What is previewed, after the dot. */
  readonly what: ReactNode;
  readonly apply: PreviewBannerAction;
  readonly cancel: PreviewBannerAction;
}

/** Above the player while a preview locks editing: what is shown, applying it and leave it. */
export function PreviewBanner({ previewing, what, apply, cancel }: PreviewBannerProps) {
  return (
    <div className="flex animate-in items-center gap-2 rounded-2xl bg-brand/10 py-1.5 pr-1.5 pl-3 ring-1 ring-brand/40 fade-in slide-in-from-top-1">
      <EyeIcon className="size-4 shrink-0 text-brand" />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-sm">
        <span className="shrink-0 font-medium">{previewing}</span>
        <span aria-hidden="true" className="shrink-0 text-muted-foreground">
          ·
        </span>
        <span className="truncate text-muted-foreground">{what}</span>
      </span>
      <Button size="sm" disabled={apply.disabled} title={apply.hint} onClick={apply.onClick}>
        {apply.pending ? <Spinner data-icon="inline-start" /> : apply.icon}
        {apply.label}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={cancel.disabled}
        title={cancel.hint}
        onClick={cancel.onClick}
      >
        {cancel.label}
      </Button>
    </div>
  );
}
