import { Match } from "effect";
import { type CSSProperties, useEffect, useLayoutEffect, useState } from "react";

import { ConnectionNotice } from "@/components/agent-connections";
import { AnnouncementDialog } from "@/components/announcement-dialog";
import { AppSidebar } from "@/components/app-sidebar";
import { CommandPalette } from "@/components/command-palette";
import { AgentPresence, DesktopSeek, useDesktopControl } from "@/components/desktop-control";
import { DesktopLicense } from "@/components/desktop-license";
import { ExternalAccessApproval } from "@/components/external-access-approval";
import { ItemPointerProvider } from "@/components/item-pointer-provider";
import { NewVideoLinks } from "@/components/new-video-links";
import { ErrorAlert } from "@/components/page";
import { QuittingOverlay } from "@/components/quitting-overlay";
import { TitleBar } from "@/components/title-bar";
import { SidebarInset } from "@/components/ui/sidebar";
import { SidebarProvider } from "@/components/ui/sidebar-provider";
import { UpdateToasts } from "@/components/update-card";
import { cn } from "@/lib/utils";

import { api, onWorkspaceChange } from "./api.ts";
import { briefApi } from "./briefApi.ts";
import { CanvasSidebar } from "./components/editor/canvas-sidebar.ts";
import { EditorSessionScope, useEditorSessions } from "./components/editor/session.tsx";
import { EditorTabs } from "./components/editor/tab-bar.tsx";
import { desktop, insetTitleBar } from "./desktop.ts";
import {
  checkAgents,
  href,
  useHashRoute,
  useLive,
  usePlan,
  useSidebarOpen,
  useSidebarWidth,
} from "./hooks.ts";
import { useMessages } from "./i18n/index.ts";
import { resetFilmStores } from "./lib/film-store.ts";
import { inactiveItems, resetItemStores } from "./lib/item-store.ts";
import { LiveState } from "./lib/live.ts";
import {
  agentsToConnect,
  needsStart,
  setupDeferred,
  skipStart,
  startSkipped,
} from "./lib/onboarding.ts";
import { Board } from "./views/Board.tsx";
import {
  LazyDevTools,
  LazyItemView,
  LazyLearn,
  LazyNewVideo,
  LazyRoute,
  LazySetup,
  LazyStart,
  LazyTemplates,
  LazyWelcome,
} from "./views/lazy-views.tsx";

const routeResetKey = (view: string, id: string | undefined) => `${view}/${id ?? ""}`;

export function App() {
  const [view, id] = useHashRoute();
  const onboarding = desktop?.onboarding;
  const onWelcome = onboarding !== undefined && view === "welcome";

  // The dev build's Dev Panel; the bridge has its tools in that window alone.
  if (desktop?.dev !== undefined && view === "dev")
    return (
      <LazyRoute resetKey={routeResetKey(view, id)} fullPage>
        <LazyDevTools dev={desktop.dev} />
      </LazyRoute>
    );

  return (
    <>
      {onboarding !== undefined && view === "welcome" ? (
        // The app's first launch runs before there is a workspace, and so a server to talk to.
        <LazyRoute resetKey={routeResetKey(view, id)} fullPage>
          <LazyWelcome onboarding={onboarding} step={id} />
        </LazyRoute>
      ) : (
        <Shell view={view} id={id} />
      )}
      {desktop?.headless && <ExternalAccessApproval />}
      <UpdateToasts />
      <QuittingOverlay />
      {desktop ? <DesktopLicense desktop={desktop} closeOnSignIn={onWelcome} /> : null}
    </>
  );
}

let activeRoot: string | undefined;

/** The board on a workspace: the sidebar and the page, or the first template while it has none. */
function Shell({ view, id }: { view: string; id: string | undefined }) {
  const t = useMessages();
  const workspace = useLive("workspace", api.workspace);
  const ws = workspace.data;
  const brief = useLive("brief", briefApi.brief);
  const plan = usePlan();
  const [skipped] = useState(view === "new" && id === "skip");
  useConnectAgents(ws?.root, skipped);
  const root = ws?.root;

  const [workspaceScope, setWorkspaceScope] = useState<{
    root: string | undefined;
    key: number;
  }>({ root: undefined, key: 0 });

  if (root !== undefined && workspaceScope.root !== root) {
    setWorkspaceScope((prev) => ({
      root,
      key: prev.root === undefined ? prev.key : prev.key + 1,
    }));
  }

  useLayoutEffect(() => {
    if (root === undefined) return;

    if (activeRoot !== undefined && activeRoot !== root) {
      resetItemStores();
      resetFilmStores();
    }

    activeRoot = root;
  }, [root]);
  const sessions = useEditorSessions(ws?.root);
  const sessionsReady = ws !== undefined && ws.root === sessions.workspace;
  useEffect(
    () => onWorkspaceChange((affects) => sessions.invalidate(inactiveItems(affects))),
    [sessions],
  );
  const editing = view === "item" && id ? id : undefined;
  const seek = useDesktopControl(ws, sessions, editing);
  const [canvasSidebar, setCanvasSidebar] = useState<boolean>();
  const [sidebarOpen, setSidebarOpen] = useSidebarOpen();
  const [sidebarWidth, setSidebarWidth] = useSidebarWidth();

  const drafted = useFirstLaunchDraft();

  // Opened with no page in mind, the workspace the first launch just made finishes it, and one
  // with no template yet starts on making one. Unknown until all have loaded; a brief that can't
  // be read doesn't hold that up.
  const startFirst =
    ws === undefined || LiveState.$is("Loading")(brief.state) || drafted === undefined
      ? undefined
      : drafted || needsStart(ws.formats.length, brief.data?.exists ?? true, startSkipped(ws.root));

  const landing =
    location.hash === "" && !LiveState.$is("Failed")(workspace.state) && startFirst !== false;

  // Opened with no page in mind, a new workspace starts on its first template. Once; after that
  // the user roams freely.
  useEffect(() => {
    if (location.hash === "" && startFirst) location.hash = href("start");
  }, [startFirst]);

  if (view === "start")
    return (
      <LazyRoute resetKey={routeResetKey(view, id)} fullPage>
        <LazyStart ws={ws} brief={brief} />
      </LazyRoute>
    );

  // Nothing to show until it is clear which page opens, so the board doesn't flash first.
  if (landing) return <div className="h-dvh bg-background" />;

  const shell = (
    <SidebarProvider
      open={canvasSidebar ?? sidebarOpen}
      onOpenChange={canvasSidebar === undefined ? setSidebarOpen : setCanvasSidebar}
      // SAFETY: CSSProperties has no index signature for custom properties; the value is a plain length.
      style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}
      // On macOS the title bar runs across the window above the sidebar and the content.
      className={cn("min-h-0", insetTitleBar ? "mt-10 h-[calc(100dvh-2.5rem)]" : "h-dvh")}
    >
      <AppSidebar
        sessions={sessions}
        ws={ws}
        plan={plan}
        view={view}
        id={id}
        width={sidebarWidth}
        onWidth={setSidebarWidth}
        collapsible={canvasSidebar === undefined ? "icon" : "offcanvas"}
      />
      <SidebarInset className="min-h-0 min-w-0 md:peer-data-[collapsible=offcanvas]:ml-1.5">
        <TitleBar
          trailing={ws && desktop?.headless && <AgentPresence key={ws.root} root={ws.root} />}
          lead={
            editing !== undefined && sessionsReady ? (
              <EditorTabs key={ws.root} sessions={sessions} route={editing} />
            ) : undefined
          }
        >
          {ws && desktop?.headless && <ConnectionNotice />}
          {Match.value(workspace.state).pipe(
            Match.tag("Failed", ({ error }) => (
              <div className="shrink-0 px-6 pb-2">
                <ErrorAlert title={t.app.unreachable} message={error} />
              </div>
            )),
            Match.orElse(() => null),
          )}
          {editing !== undefined ? (
            sessionsReady && (
              <EditorSessionScope key={`${ws.root}/${editing}`} id={editing} sessions={sessions}>
                <CanvasSidebar value={setCanvasSidebar}>
                  <DesktopSeek value={seek}>
                    <LazyRoute resetKey={routeResetKey(view, id)}>
                      <LazyItemView id={editing} workspace={ws} />
                    </LazyRoute>
                  </DesktopSeek>
                </CanvasSidebar>
              </EditorSessionScope>
            )
          ) : view === "new" ? (
            <LazyRoute resetKey={routeResetKey(view, id)}>
              <LazyNewVideo defaultAgent={ws?.config.agent.default} />
            </LazyRoute>
          ) : (
            // Keyed by view so each view opens scrolled to the top.
            <div key={view} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
              {renderView(view, id)}
            </div>
          )}
        </TitleBar>
      </SidebarInset>
      <NewVideoLinks />
      <CommandPalette editing={editing} />
      <AnnouncementDialog />
    </SidebarProvider>
  );

  return <ItemPointerProvider key={workspaceScope.key}>{shell}</ItemPointerProvider>;
}

/**
 * In the app, connects every agent ready to run when none is connected yet, once: the user set one
 * up on the way to the workspace, so there is nothing left to ask. Runs from the board don't need
 * it, so nothing waits on it; connecting only lets the user's agent reach the workspace elsewhere.
 */
function useConnectAgents(root: string | undefined, skipped: boolean): void {
  useEffect(() => {
    if (root === undefined || desktop === undefined) return;

    if (skipped) {
      skipStart(root, true);

      if (location.hash === href("new", "skip")) location.replace(href("new"));

      return;
    }

    if (desktop.headless || setupDeferred(root)) return;

    void checkAgents().then(
      (statuses) => {
        if (statuses.some((status) => status.connected)) return;

        return Promise.allSettled(
          agentsToConnect(statuses).map((agent) => api.connectAgent(agent)),
        );
      },
      () => {
        // Setup shows what went wrong, when the user goes there.
      },
    );
  }, [root, skipped]);
}

/**
 * Whether the desktop's first launch left its answers for the board to finish with, as it does
 * when it opens the workspace it made; unknown until the app answers. A browser has none.
 */
function useFirstLaunchDraft(): boolean | undefined {
  const onboarding = desktop?.onboarding;
  const [drafted, setDrafted] = useState(onboarding === undefined ? false : undefined);

  useEffect(() => {
    void onboarding?.draft().then(
      (draft) => setDrafted(draft !== undefined),
      () => setDrafted(false),
    );
  }, [onboarding]);

  return drafted;
}

function renderView(view: string, id: string | undefined) {
  const resetKey = routeResetKey(view, id);

  if (view === "learn")
    return (
      <LazyRoute resetKey={resetKey}>
        <LazyLearn />
      </LazyRoute>
    );

  if (view === "templates")
    return (
      <LazyRoute resetKey={resetKey}>
        <LazyTemplates selected={id} />
      </LazyRoute>
    );

  if (view === "setup")
    return (
      <LazyRoute resetKey={resetKey}>
        <LazySetup />
      </LazyRoute>
    );

  return <Board />;
}
