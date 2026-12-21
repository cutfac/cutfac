import { Option } from "effect";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { ErrorAlert, ListSkeleton } from "@/components/page";
import { SelectionArea } from "@/components/selection-area";
import { InTitleBar } from "@/components/title-bar";
import type { DroppedFile } from "@/components/ui/dropzone";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

import { itemNotFoundMessage } from "../../../src/core/errors.ts";
import { api, type WorkspaceInfo } from "../api.ts";
import { clearAdopt } from "../components/editor/adopt-flow.tsx";
import { ReplyTimesProvider, type ReplyTimes } from "../components/editor/agent-question.tsx";
import {
  detachEverywhere,
  ReferenceStrip,
  useAttachments,
} from "../components/editor/attachments.tsx";
import type { BoxAsk } from "../components/editor/box-prompt.tsx";
import { CanvasDetachContext } from "../components/editor/canvas-window.tsx";
import { Chat, ChatComposer, ChatTabs } from "../components/editor/chat.tsx";
import { editInput, preferredAgent, sendRequest } from "../components/editor/composer.tsx";
import { Details } from "../components/editor/details.tsx";
import { SectionGrip } from "../components/editor/dock-grip.tsx";
import { EditorStage } from "../components/editor/editor-stage.tsx";
import { VersionHistory } from "../components/editor/history.tsx";
import { useItemCanvas } from "../components/editor/item-canvas.ts";
import { MediaStrip } from "../components/editor/item-media.tsx";
import { Toolbar } from "../components/editor/item-toolbar.tsx";
import { ItemDock } from "../components/editor/planning-dock.tsx";
import { MergePreviewProvider } from "../components/editor/preview-banner.tsx";
import { RenderProvider } from "../components/editor/render-card.tsx";
import { useSampleGuide } from "../components/editor/sample-guide.tsx";
import { ShortcutsDialog } from "../components/editor/shortcuts.tsx";
import { ItemDir } from "../components/editor/style-artwork.tsx";
import { useAdoptLanding } from "../components/editor/use-adopt-landing.ts";
import { useEditorPlayback } from "../components/editor/use-editor-playback.ts";
import { useItemHistory } from "../components/editor/use-item-history.ts";
import { useRunStream } from "../components/editor/use-run-stream.ts";
import { useSelection } from "../components/editor/use-selection.ts";
import { useAgentStatuses, useLive, useModelPicks } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";
import { useEditCommands, type EditCommand } from "../lib/edit-commands.ts";
import { usePlaybackKeys } from "../lib/editor-keys.ts";
import { useEditorSession, useSessionField } from "../lib/editor-session.ts";
import { redoable, undoable } from "../lib/history.ts";
import { LiveState } from "../lib/live.ts";
import { chatSelection } from "../lib/models.ts";
import { pinsOn } from "../lib/requests.ts";
import { askingOf } from "../lib/run.ts";
import { NO_TARGET, withRange } from "../lib/target.ts";

export function ItemView({ id, workspace }: { id: string; workspace: WorkspaceInfo }) {
  const session = useEditorSession();

  const {
    state: load,
    data: item,
    setData,
    reload,
  } = useLive(`item:${id}`, () => api.item(id), session.item, id);

  const restoring = useSyncExternalStore(session.subscribe, session.waiting);
  useLayoutEffect(() => {
    if (LiveState.$is("Loaded")(load)) session.rememberItem(load.data);
  }, [session, load]);
  const { player } = session;
  const captionEditing = useSyncExternalStore(session.subscribe, session.editing);
  const [selectedTarget] = useSessionField("target");
  const run = useSyncExternalStore(session.subscribeRun, session.getRun);
  const [shortcuts, setShortcuts] = useState(false);
  const [tab, setTab] = useSessionField("tab");
  const statuses = useAgentStatuses();
  const { chosen, picks: defaults, pick: pickModel } = useModelPicks(statuses, workspace.root, id);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const reuse = useRef<(body: string) => void>(null);

  const {
    versionView,
    files,
    draft,
    film,
    preview,
    merging,
    media,
    rendered,
    download,
    renderView,
    video,
    videoSrc,
    playback,
    ratio,
    setMediaName,
    live,
    filmError,
    clips,
    onFilm,
    showComposition,
    reloadComposition,
  } = useEditorPlayback(id, item, player, run, selectedTarget, reload);

  const editing = captionEditing || clips.pending;

  const { canvasPage, mainPage, detach, child } = useItemCanvas(
    item,
    run,
    { editing, history: versionView.open, preview: !!preview, merging },
    reload,
  );

  const { target, ghost, loop, setLoop, point, clear, retarget, show, pick, applied } =
    useSelection(player, files, media, film, detach.isDetached);

  useAdoptLanding({
    item,
    film,
    previewing: preview !== undefined || merging,
    editing: editing || mainPage !== undefined,
    player,
    media,
    setMediaName,
    point,
    setLoop,
  });

  useEffect(() => () => clearAdopt(id), [id]);

  const running = item !== undefined && (item.running || run.status === "running");

  const history = useItemHistory(
    setData,
    item,
    live === undefined ? undefined : { output: live.film.output, revision: live.revision },
    showComposition,
    reloadComposition,
  );

  const chatFiles = useAttachments(id, setData);
  const boxFiles = useAttachments(id, setData, "boxAttachments");
  const guide = useSampleGuide(id, player, target.region);
  const t = useMessages();

  useRunStream(id, session);

  const clearSubmitted = () => point((current) => (current === target ? NO_TARGET : current));
  const focusComposer = () => inputRef.current?.focus({ preventScroll: true });

  function attachToChat(dropped: ReadonlyArray<DroppedFile>) {
    chatFiles.add(dropped);
    focusComposer();
  }

  const replyTimes: ReplyTimes | undefined =
    video && !mainPage
      ? {
          duration: playback.duration,
          onPick: (from, to) => {
            retarget(withRange(NO_TARGET, from, to, playback.fps));
            focusComposer();
          },
        }
      : undefined;

  function edit(command: EditCommand) {
    if (item === undefined || running || editing || preview || merging || mainPage) return;

    const entry = command === "undo" ? undoable(item.history) : redoable(item.history);

    if (Option.isSome(entry)) history.step(command, item.id);
  }

  useEditCommands(edit);

  usePlaybackKeys({
    player,
    video: video && !mainPage,
    fps: playback.fps,
    target,
    point,
    clear,
    hasGhost: ghost !== undefined,
    previewing: preview !== undefined,
    closePreview: () => versionView.show(undefined),
    toggleLoop: () => setLoop((value) => !value),
    onShortcuts: () => setShortcuts(true),
  });

  if (LiveState.$is("Failed")(load) && item === undefined) {
    if (load.error === itemNotFoundMessage(id)) {
      return (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              <span className="text-muted-foreground">{t.item.missingTitle}</span>
            </EmptyTitle>
            <EmptyDescription>{t.item.missingDescription}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      );
    }

    return (
      <div className="flex-1 p-6">
        <ErrorAlert title={t.item.openError} message={load.error} />
      </div>
    );
  }

  if (item === undefined || restoring) {
    // Shows only once loading takes a moment, so a video that opens at once doesn't flash it.
    return (
      <div className="flex-1 animate-in p-6 delay-300 duration-200 fill-mode-backwards fade-in">
        <ListSkeleton rows={4} />
      </div>
    );
  }

  const pins = preview === undefined ? pinsOn(item, media?.name, run, film) : [];
  const fallback = preferredAgent(workspace.config.agent.default, statuses);
  const latest = run.agent === undefined ? item.active : run;
  const { agent, picks } = chatSelection(chosen, fallback, defaults, latest, item.doc.feedback);
  const inEditor = editing || !!mainPage;

  const steering =
    running &&
    agent !== "queue" &&
    agent !== "opencode" &&
    (!latest || (latest.agent === agent && latest.model === picks[agent].model));

  const ask: BoxAsk = {
    item,
    agent,
    statuses,
    picks,
    steering,
    files: boxFiles,
    suggestion: guide.suggestion,
    onSend: (body, versions, attachments, delivery) =>
      sendRequest(
        item,
        editInput(
          body,
          agent,
          picks[agent],
          media,
          target,
          versions,
          attachments,
          delivery,
          merging ? undefined : live?.revision,
        ),
        setData,
        session.setRun,
        clips.prepare,
      ).then((sentTo) => {
        setTab("chat");
        versionView.close();

        // `/feedback` leaves the box drawn, so the request about it can still follow.
        if (sentTo === "item") {
          clearSubmitted();
          guide.sent(versions);
        }

        return sentTo;
      }),
  };

  return (
    <CanvasDetachContext value={detach}>
      <ItemDir value={item?.dir}>
        <InTitleBar>
          <Toolbar
            live={filmError ? undefined : live}
            item={item}
            editing={inEditor || preview !== undefined}
            locked={merging}
            planning={!!mainPage}
            media={inEditor || !download ? undefined : `${item.dir}/${download.name}`}
            running={running}
            agent={run.agent}
            asking={askingOf(run)}
            versions={versionView.open}
            onItem={setData}
            onEdit={edit}
            onVersions={versionView.toggle}
            onShortcuts={() => setShortcuts(true)}
          />
        </InTitleBar>
        <MergePreviewProvider>
          <ItemDock
            canvas={
              canvasPage
                ? {
                    page: canvasPage,
                    item,
                    onItem: setData,
                    onRun: session.setRun,
                    agent,
                    settings: picks[agent],
                    busy: running,
                  }
                : undefined
            }
            child={child}
            detached={detach.detached}
            attention={!!askingOf(run)}
            stage={
              <EditorStage
                item={item}
                run={run}
                running={running}
                player={player}
                live={live}
                clips={clips}
                filmError={filmError}
                onFilm={onFilm}
                playback={playback}
                media={media}
                rendered={rendered}
                ratio={ratio}
                video={video}
                videoSrc={videoSrc}
                versionView={versionView}
                restoreVersion={(version) => history.restore(item.id, version)}
                renderView={renderView}
                guide={guide}
                pins={pins}
                target={target}
                ghost={ghost}
                loop={loop}
                setLoop={setLoop}
                point={point}
                clear={clear}
                retarget={retarget}
                setItem={setData}
                setMediaName={setMediaName}
                reload={reload}
                editing={editing}
                merging={merging}
                focusComposer={focusComposer}
                ask={ask}
                onAttach={attachToChat}
                onPin={(feedback) => {
                  show(feedback);
                  setTab("chat");
                }}
              />
            }
            // A strip shows once it holds something to choose from: a second file, or a file kept for agents.
            strips={{
              media:
                mainPage || media === undefined || files.length < 2 ? undefined : (
                  <MediaStrip
                    item={item}
                    files={files}
                    draft={draft}
                    shown={media}
                    waiting={playback.waiting || playback.pending}
                    poster={playback.cached?.poster}
                    onPick={pick}
                    onItem={setData}
                    onUploaded={setMediaName}
                  />
                ),
              references:
                item.references.length === 0 ? undefined : (
                  <ReferenceStrip
                    item={item}
                    onItem={setData}
                    onPreview={() => player.pause()}
                    onAttach={(path) => {
                      chatFiles.attach(path);
                      focusComposer();
                    }}
                    onDetach={(path) => detachEverywhere([chatFiles, boxFiles], path)}
                  />
                ),
            }}
            chat={
              <aside className="flex min-h-0 flex-1 flex-col">
                {/* Kept mounted under the version history, so the chat keeps its scroll and drafts. */}
                <div className={cn("flex min-h-0 flex-1 flex-col", versionView.open && "hidden")}>
                  <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1">
                    <ChatTabs details grip={!versionView.open} />
                    {/* Kept mounted so the chat keeps its scroll and a half-written answer across tabs. */}
                    <TabsContent value="chat" keepMounted className="flex min-h-0 flex-col">
                      <RenderProvider value={renderView}>
                        <ReplyTimesProvider value={replyTimes}>
                          <Chat
                            reuse={reuse}
                            item={item}
                            media={media}
                            run={run}
                            statuses={statuses}
                            agent={agent}
                            picks={picks}
                            onAgent={(runner) => pickModel(runner, picks[runner])}
                            inputRef={inputRef}
                            onItem={setData}
                            onRun={session.setRun}
                            film={film}
                            onShow={show}
                            onRetarget={retarget}
                            onCompare={() => player.pause()}
                            onApplied={applied}
                          />
                        </ReplyTimesProvider>
                      </RenderProvider>
                    </TabsContent>
                    <TabsContent value="details" className="min-h-0 overflow-y-auto">
                      <SelectionArea className="p-4">
                        <Details item={item} onItem={setData} />
                      </SelectionArea>
                    </TabsContent>
                  </Tabs>
                  {captionEditing && (
                    <output className="px-3 text-center text-xs text-muted-foreground">
                      {t.render.finishCaption}
                    </output>
                  )}
                  <ChatComposer
                    blocked={editing || preview !== undefined || (!mainPage && !!target.lost)}
                    reuse={reuse}
                    item={item}
                    media={preview ? rendered : media}
                    revision={preview || merging ? undefined : live?.revision}
                    selectionFilm={{
                      output: filmError ? undefined : live?.film.output,
                      editing: editing || !!live?.editing,
                      preview: !!preview || merging,
                      planning: !!mainPage,
                    }}
                    onReveal={versionView.close}
                    prepare={clips.prepare}
                    hasContent={media !== undefined}
                    target={mainPage ? NO_TARGET : target}
                    statuses={statuses}
                    agent={agent}
                    steering={steering}
                    picks={picks}
                    onPick={pickModel}
                    run={run}
                    inputRef={inputRef}
                    files={chatFiles}
                    onItem={setData}
                    onRun={session.setRun}
                    onClearTarget={clearSubmitted}
                    onSent={() => {
                      setTab("chat");

                      if (!mainPage && !detach.isDetached()) session.set("storyPick", undefined);
                    }}
                  />
                </div>
                {versionView.open ? (
                  <VersionHistory
                    item={item}
                    running={running}
                    previewing={preview?.id}
                    onPreview={versionView.show}
                    onClose={versionView.close}
                    grip={<SectionGrip section="chat" />}
                  />
                ) : null}
              </aside>
            }
          />
        </MergePreviewProvider>
        <ShortcutsDialog open={shortcuts} onOpenChange={setShortcuts} />
      </ItemDir>
    </CanvasDetachContext>
  );
}
