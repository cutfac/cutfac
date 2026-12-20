import { Option } from "effect";
import {
  ArrowRightIcon,
  TargetIcon,
  ClapperboardIcon,
  LanguagesIcon,
  LayoutTemplateIcon,
  MessageSquareIcon,
  PlugZapIcon,
  PencilLineIcon,
  PlusIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { FeedbackDialog } from "@/components/feedback-dialog";
import { ItemMenu } from "@/components/item-menu";
import {
  PointerDropTarget,
  usePointerDrag,
  usePointerItems,
} from "@/components/item-pointer-provider";
import { PlanCard } from "@/components/plan-card";
import { RenameField, useRenaming } from "@/components/rename-field";
import { SidebarResizer } from "@/components/sidebar-resizer";
import { rowBackground, rowTitle } from "@/components/sidebar-row";
import { StatusDot } from "@/components/status-dot";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader } from "@/components/ui/sidebar";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar-menu";
import { useSidebar } from "@/components/ui/sidebar-provider";
import { UpdateCard } from "@/components/update-card";
import { TabMarkIcon, workText } from "@/components/work-state";
import { WorkspaceMenu } from "@/components/workspace-menu";

import { videoId } from "../../../src/core/sceneSchema.ts";
import type { ItemPointer, ItemSummary, Plan, WorkspaceInfo } from "../api.ts";
import { desktop, insetTitleBar } from "../desktop.ts";
import { href, type Live } from "../hooks.ts";
import {
  isLocale,
  LOCALE_NAMES,
  LOCALES,
  setLocale,
  useLocale,
  useMessages,
} from "../i18n/index.ts";
import { APP_KEYS } from "../lib/app-commands.ts";
import type { EditorSessions } from "../lib/editor-sessions.ts";
import { tabMark, type TabMark } from "../lib/editor-tabs.ts";
import { openNewVideo } from "../lib/firstVideo.ts";
import { pointerOf } from "../lib/item-pointer.ts";
import { archiveItems, moveItems } from "../lib/items.ts";
import { handleLinkClick } from "../lib/link-click.ts";
import { failureSeen } from "../lib/render-seen.ts";
import { attention, inProgress } from "../lib/work.ts";

interface MainNavItem {
  view: "board" | "learn" | "templates";
  icon: LucideIcon;
}

export const MAIN_NAV: ReadonlyArray<MainNavItem> = [
  { view: "board", icon: ClapperboardIcon },
  { view: "learn", icon: TargetIcon },
  { view: "templates", icon: LayoutTemplateIcon },
];

interface LinkRowProps {
  pointer?: ItemPointer;
  to: string;
  active: boolean;
  tooltip?: ReactNode;
  title?: string | undefined;
  /** How many videos wait for the user there, at the row's right edge; nothing when zero. */
  badge?: number | undefined;
  /** Where the item stands, as a mark at the row's right edge; none when it stays quiet. */
  mark?: Option.Option<TabMark> | undefined;
  /** What the mark says, read out for screen readers. */
  markLabel?: string | undefined;
  /** What a right click on the row offers, as a context menu's content. */
  menu?: ReactNode;
  /** Opens the row's video as a background tab, when there is a tab strip to put it in. */
  onBackground?: (() => void) | undefined;
  children: ReactNode;
}

/** One sidebar row that navigates; the narrow-screen sheet closes behind it. */
function LinkRow({
  pointer,
  to,
  active,
  tooltip,
  title,
  badge,
  mark = Option.none(),
  markLabel,
  menu,
  onBackground,
  children,
}: LinkRowProps) {
  const t = useMessages();
  const drag = usePointerDrag();
  const { setOpenMobile } = useSidebar();
  const markValue = Option.getOrUndefined(mark);

  const open = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    handleLinkClick(event, {
      openInBackground: onBackground,
      navigate: () => {
        location.hash = to;
      },
      close: () => setOpenMobile(false),
    });
  };

  const row = (
    <>
      <SidebarMenuButton
        isActive={active}
        tooltip={tooltip}
        render={
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the label is the button's children
          <a
            href={to}
            draggable={!!pointer}
            onDragStart={pointer && ((event) => drag(event, pointer))}
            title={title}
            aria-current={active ? "page" : undefined}
            onClick={open}
            onAuxClick={open}
            onMouseDown={(event) => {
              if (event.button === 1) event.preventDefault();
            }}
          />
        }
      >
        {children}
      </SidebarMenuButton>
      {badge ? (
        <SidebarMenuBadge aria-label={t.nav.waiting(badge)}>{badge}</SidebarMenuBadge>
      ) : null}
      {markValue === undefined ? null : (
        // Beside the label, or by the icon's corner while the sidebar is folded to icons.
        <span className="pointer-events-none absolute top-3.25 right-2.75 flex items-center justify-center group-data-[collapsible=icon]:top-0.5 group-data-[collapsible=icon]:right-0.5">
          <TabMarkIcon mark={markValue} label={markLabel} />
        </span>
      )}
    </>
  );

  if (menu === undefined) return <SidebarMenuItem>{row}</SidebarMenuItem>;

  return (
    <ContextMenu>
      {/* The menu button lights while the row's menu is open, as on hover. */}
      <ContextMenuTrigger render={<SidebarMenuItem />}>{row}</ContextMenuTrigger>
      {menu}
    </ContextMenu>
  );
}

/** A video's row, or its title as a field while the user renames it there. */
function VideoRow({ item, children }: { item: ItemSummary; children: ReactNode }) {
  if (!useRenaming(item.id, "sidebar")) return children;

  return (
    <SidebarMenuItem>
      <SidebarMenuButton render={<div />}>
        <StatusDot status={item.status} />
        <RenameField item={item} />
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function LanguageMenu() {
  const t = useMessages();
  const locale = useLocale();

  return (
    <SidebarMenuItem>
      <DropdownMenu>
        <DropdownMenuTrigger render={<SidebarMenuButton tooltip={t.language.label} />}>
          <LanguagesIcon />
          <span>
            <span className="sr-only">{t.language.label}: </span>
            {LOCALE_NAMES[locale]}
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="min-w-40">
          <DropdownMenuRadioGroup
            value={locale}
            onValueChange={(value) => {
              if (isLocale(value)) setLocale(value);
            }}
          >
            {LOCALES.map((option) => (
              <DropdownMenuRadioItem key={option} value={option} lang={option} closeOnClick>
                {LOCALE_NAMES[option]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
}

/** A collapsed row's name, and its shortcut where it has one. */
function withKeys(label: string, keys: string | undefined): ReactNode {
  if (keys === undefined) return label;

  return (
    <>
      {label} <Kbd>{keys}</Kbd>
    </>
  );
}

interface AppSidebarProps {
  sessions: EditorSessions;
  ws: WorkspaceInfo | undefined;
  plan: Live<Plan>;
  view: string;
  /** The open item or template, from the second part of the route. */
  id: string | undefined;
  /** The sidebar's width in pixels, which its right edge drags. */
  width: number;
  onWidth: (width: number) => void;
  /** Folded to icons, or out of the window entirely, as while the planning canvas fills it. */
  collapsible: "icon" | "offcanvas";
}

export function AppSidebar({
  sessions,
  ws,
  plan,
  view,
  id,
  width,
  onWidth,
  collapsible,
}: AppSidebarProps) {
  const t = useMessages();
  const { open, isMobile } = useSidebar();
  const live = usePointerItems();
  const items = live.data ?? [];
  const drafts = useSyncExternalStore(sessions.subscribe, sessions.drafts);
  const hasDraft = (itemId: string) => drafts.has(itemId);

  const videos = inProgress(items, failureSeen, hasDraft);

  const editing = view === "item" && id ? videoId(id) : undefined;
  const notice = attention(items, failureSeen);

  // The desktop app's Dock badge and notifications follow what waits for the user.
  useEffect(() => desktop?.setAttention(notice), [notice]);

  // An open video that is not listed leaves Board lit, as the board is where it lives.
  const boardActive =
    view === "board" || (editing !== undefined && !videos.some(({ item }) => item.id === editing));

  return (
    <Sidebar
      collapsible={collapsible}
      // Out of the window, its rows stay out of the tab order and the pointer's reach.
      inert={collapsible === "offcanvas" && !open && !isMobile}
      // The sidebar frames the content beside it, which sits in it as a card. On macOS it sits under
      // the title bar, on the window's sidebar material.
      variant="inset"
      {...(insetTitleBar && { className: "top-10 h-[calc(100svh-2.5rem)]" })}
    >
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <WorkspaceMenu ws={ws} />
          </SidebarMenuItem>
          <SidebarMenuItem>
            <PointerDropTarget
              label={t.creative.startFromVideo}
              onPointerDrop={(pointer) => openNewVideo({ pointers: [pointer] })}
            >
              <SidebarMenuButton
                tooltip={withKeys(t.nav.newVideo, APP_KEYS.newVideo)}
                isActive={view === "new"}
                onClick={() => openNewVideo()}
              >
                <PlusIcon />
                <span>{t.nav.newVideo}</span>
              </SidebarMenuButton>
            </PointerDropTarget>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu aria-label={t.nav.main}>
              {MAIN_NAV.map(({ view: target, icon: Icon }) => (
                <LinkRow
                  key={target}
                  to={href(target)}
                  active={target === "board" ? boardActive : view === target}
                  tooltip={withKeys(t.nav[target], APP_KEYS[target])}
                  badge={target === "board" ? notice.waiting : undefined}
                >
                  <Icon />
                  <span>{t.nav[target]}</span>
                </LinkRow>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {videos.length > 0 ? (
          <SidebarGroup className="group-data-[collapsible=icon]:hidden">
            <SidebarGroupLabel>{t.nav.inProgress}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {videos.map(({ item: video, work }) => {
                  const state = workText(work, t);
                  const background = rowBackground(video.id, editing, sessions);
                  const hint = background === undefined ? undefined : t.itemActions.newTabHint;

                  return (
                    <VideoRow key={video.id} item={video}>
                      <LinkRow
                        pointer={pointerOf(video)}
                        to={href("item", video.id)}
                        active={video.id === editing}
                        title={rowTitle(
                          t.nav.videoTitle(video.title, t.status[video.status], state),
                          hint,
                        )}
                        mark={tabMark(work)}
                        markLabel={state}
                        onBackground={background}
                        menu={
                          <ItemMenu
                            items={[video]}
                            renameIn="sidebar"
                            onMove={(moving, status) => moveItems(live, moving, status)}
                            onArchive={(archiving) => void archiveItems(archiving, t)}
                            onOpenInBackground={background}
                          />
                        }
                      >
                        <StatusDot status={video.status} />
                        <span className="sr-only">{t.status[video.status]}</span>
                        <span className="min-w-0 truncate">{video.title}</span>
                        {hasDraft(video.id) && (
                          <span
                            className="shrink-0 text-sidebar-foreground/65"
                            title={t.render.draft}
                          >
                            <PencilLineIcon aria-label={t.render.draft} className="size-3.5" />
                          </span>
                        )}
                      </LinkRow>
                    </VideoRow>
                  );
                })}
                <LinkRow to={href("board")} active={false}>
                  <ArrowRightIcon />
                  <span>{t.nav.allVideos}</span>
                </LinkRow>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
      </SidebarContent>
      <SidebarFooter>
        <UpdateCard />
        <PlanCard plan={plan.data} />
        <SidebarMenu>
          <LinkRow
            to={href("setup")}
            active={view === "setup"}
            tooltip={withKeys(t.nav.setup, APP_KEYS.setup)}
          >
            <PlugZapIcon />
            <span>{t.nav.setup}</span>
          </LinkRow>
          <LanguageMenu />
          <SidebarMenuItem>
            <FeedbackDialog
              trigger={
                <SidebarMenuButton tooltip={t.nav.sendFeedback}>
                  <MessageSquareIcon />
                  <span>{t.nav.sendFeedback}</span>
                </SidebarMenuButton>
              }
            />
          </SidebarMenuItem>
          {desktop?.openDevPanel ? (
            // Only in the dev build, so it isn't translated.
            <SidebarMenuItem>
              <SidebarMenuButton tooltip="Dev Panel" onClick={desktop.openDevPanel}>
                <WrenchIcon />
                <span>Dev Panel</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
        </SidebarMenu>
      </SidebarFooter>
      <SidebarResizer width={width} onWidth={onWidth} />
    </Sidebar>
  );
}
