import {
  Component,
  createContext,
  createElement,
  Suspense,
  use,
  type ComponentType,
  type ReactNode,
} from "react";

import { ErrorAlert } from "@/components/page";
import { Button } from "@/components/ui/button";

import { useMessages } from "../i18n/index.ts";
import { errorText } from "../lib/notify.ts";

export function FullPageFallback() {
  return <div className="h-dvh bg-background" aria-busy="true" />;
}

export function RouteFallback() {
  return <div className="flex min-h-0 flex-1 bg-background" aria-busy="true" />;
}

export function cached<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  let loaded: T | undefined;

  function preload() {
    pending ??= load().then(
      (value) => {
        loaded = value;

        return value;
      },
      (cause: unknown) => {
        pending = undefined;
        throw cause;
      },
    );

    return pending;
  }

  preload.peek = () => loaded;

  return preload;
}

class ChunkLoadError extends Error {
  constructor(cause: unknown) {
    super(errorText(cause), { cause });
  }
}

function isChunkError(error: Error) {
  return (
    error instanceof ChunkLoadError ||
    error.message.startsWith("Unable to preload CSS for ") ||
    (error instanceof TypeError &&
      (error.message.startsWith("Failed to fetch dynamically imported module: ") ||
        error.message.startsWith("error loading dynamically imported module: ") ||
        error.message === "Importing a module script failed."))
  );
}

type PropsOf<M, K extends keyof M> = M[K] extends ComponentType<infer P extends object> ? P : never;

const RouteAttempt = createContext(Symbol());

export function lazyNamed<M extends object, K extends keyof M & string>(
  load: (() => Promise<M>) & { peek?: () => M | undefined },
  name: K,
) {
  type Props = PropsOf<M, K>;

  let pending: Promise<M> | undefined;
  let failedAttempt: symbol | undefined;

  function request(attempt: symbol) {
    pending ??= load().catch((cause: unknown) => {
      failedAttempt = attempt;
      throw new ChunkLoadError(cause);
    });

    return pending;
  }

  function LazyView(props: Props) {
    const attempt = use(RouteAttempt);

    if (failedAttempt !== undefined && failedAttempt !== attempt) {
      pending = undefined;
      failedAttempt = undefined;
    }

    // A suspended render must finish with the same promise it passed to use().
    const warm = pending === undefined ? load.peek?.() : undefined;
    const module = warm ?? use(request(attempt));

    // SAFETY: The module exports `name` as its view component, with its own props contract.
    const View = module[name] as ComponentType<Props>;

    return createElement<Props>(View, props);
  }

  return LazyView;
}

interface RouteErrorBoundaryProps {
  readonly resetKey: string;
  readonly fullPage: boolean;
  readonly children: ReactNode;
}

interface RouteErrorBoundaryState {
  readonly error: unknown | undefined;
  readonly attempt: symbol;
  readonly resetKey: string;
}

class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = {
    error: undefined,
    attempt: Symbol(),
    resetKey: this.props.resetKey,
  };

  static getDerivedStateFromError(cause: unknown): Partial<RouteErrorBoundaryState> {
    return { error: cause };
  }

  static getDerivedStateFromProps(
    props: RouteErrorBoundaryProps,
    state: RouteErrorBoundaryState,
  ): Partial<RouteErrorBoundaryState> | null {
    if (props.resetKey === state.resetKey) return null;

    return { error: undefined, resetKey: props.resetKey, attempt: Symbol() };
  }

  retry = () => {
    this.setState({ error: undefined, attempt: Symbol() });
  };

  render() {
    const { error, attempt } = this.state;

    if (error !== undefined) {
      const chunkError = error instanceof Error && isChunkError(error);

      return (
        <RouteError
          message={errorText(error)}
          chunkError={chunkError}
          fullPage={this.props.fullPage}
          onRetry={chunkError ? () => location.reload() : this.retry}
        />
      );
    }

    return <RouteAttempt value={attempt}>{this.props.children}</RouteAttempt>;
  }
}

function RouteError({
  message,
  chunkError,
  fullPage,
  onRetry,
}: {
  message: string;
  chunkError: boolean;
  fullPage: boolean;
  onRetry: () => void;
}) {
  const t = useMessages();

  const frame = fullPage
    ? "flex h-dvh items-center justify-center bg-background p-6"
    : "flex min-h-0 flex-1 items-start justify-center bg-background p-6";

  return (
    <div className={frame}>
      <div className="flex w-full max-w-md flex-col gap-3">
        <ErrorAlert {...(chunkError && { title: t.app.unreachable })} message={message} />
        <Button type="button" size="sm" className="self-start" onClick={onRetry}>
          {t.render.retry}
        </Button>
      </div>
    </div>
  );
}

export function LazyRoute({
  resetKey,
  fullPage = false,
  children,
}: {
  resetKey: string;
  fullPage?: boolean;
  children: ReactNode;
}) {
  return (
    <RouteErrorBoundary resetKey={resetKey} fullPage={fullPage}>
      <Suspense fallback={fullPage ? <FullPageFallback /> : <RouteFallback />}>{children}</Suspense>
    </RouteErrorBoundary>
  );
}

export function createRoutePreloader(
  loaders: Readonly<Record<string, () => Promise<object>>>,
): (view: string) => void {
  return (view) => {
    void loaders[view]?.().catch(() => undefined);
  };
}

export const preloadItemView = cached(() => import("./ItemView.tsx"));

// New Video hands drafts to the editor in memory, so a chunk reload after handoff would lose them.
export const preloadNewVideo = cached(async () => {
  const [newVideo] = await Promise.all([
    import("./NewVideo.tsx"),
    preloadItemView(),
    import("../components/editor/story-canvas.tsx"),
  ]);

  return newVideo;
});

export const preloadLearn = cached(() => import("./Learn.tsx"));

export const preloadTemplates = cached(() => import("./Templates.tsx"));

export const preloadSetup = cached(() => import("./Setup.tsx"));

export const preloadStart = cached(() => import("./Start.tsx"));

export const preloadWelcome = cached(() => import("./Welcome.tsx"));

export const preloadDevTools = cached(() => import("./DevTools.tsx"));

const routePreload = createRoutePreloader({
  item: preloadItemView,
  new: preloadNewVideo,
  learn: preloadLearn,
  templates: preloadTemplates,
  setup: preloadSetup,
  start: preloadStart,
  welcome: preloadWelcome,
  dev: preloadDevTools,
});

export function preloadRoute(view: string): void {
  routePreload(view);
}

export const LazyItemView = lazyNamed(preloadItemView, "ItemView");

export const LazyNewVideo = lazyNamed(preloadNewVideo, "NewVideo");

export const LazyLearn = lazyNamed(preloadLearn, "Learn");

export const LazyTemplates = lazyNamed(preloadTemplates, "Templates");

export const LazySetup = lazyNamed(preloadSetup, "Setup");

export const LazyStart = lazyNamed(preloadStart, "Start");

export const LazyWelcome = lazyNamed(preloadWelcome, "Welcome");

export const LazyDevTools = lazyNamed(preloadDevTools, "DevTools");
