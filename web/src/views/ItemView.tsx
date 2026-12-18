import { Option } from "effect";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { ErrorAlert, ListSkeleton } from "@/components/page";
import { SelectionArea } from "@/components/selection-area";
import { InTitleBar } from "@/components/title-bar";
import type { DroppedFile } from "@/components/ui/dropzone";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

import { api, onAgentRun, type WorkspaceInfo } from "../api.ts";
import { ReplyTimesProvider, type ReplyTimes } from "../components/editor/agent-question.tsx";
import {
  detachEverywhere,
  ReferenceStrip,
  useAttachments,
} from "../components/editor/attachments.tsx";
import { Chat, ChatComposer, ChatTabs } from "../components/editor/chat.tsx";
import { editInput, preferredAgent, sendRequest } from "../components/editor/composer.tsx";
import { CompositionBar } from "../components/editor/composition.tsx";
import { useStoryPage } from "../components/editor/creative-page.ts";
import { Details } from "../components/editor/details.tsx";
import { SectionGrip } from "../components/editor/dock-grip.tsx";
import { PreviewBar } from "../components/editor/history-preview.tsx";
import { useItemHistory, VersionHistory } from "../components/editor/history.tsx";
import { MediaStrip, NoMedia } from "../components/editor/item-media.tsx";
import { Toolbar } from "../components/editor/item-toolbar.tsx";
import { ItemDock } from "../components/editor/planning-dock.tsx";
import { RenderFrame, RenderProvider } from "../components/editor/render-card.tsx";
import { SampleGuideCard, useSampleGuide } from "../components/editor/sample-guide.tsx";
import { SceneStrip } from "../components/editor/scene-strip.tsx";
import { ShortcutsDialog } from "../components/editor/shortcuts.tsx";
import { Stage } from "../components/editor/stage.tsx";
import { StoryStage } from "../components/editor/storyboard.tsx";
import { Timeline } from "../components/editor/timeline.tsx";
import { Transport } from "../components/editor/transport.tsx";
import { useEditorPlayback } from "../components/editor/use-editor-playback.ts";
import { useSelection } from "../components/editor/use-selection.ts";
import { useAgentStatuses, useLive, useModelPicks } from "../hooks.ts";
import { useMessages } from "../i18n/index.ts";
import { useEditCommands, type EditCommand } from "../lib/edit-commands.ts";
import { usePlaybackKeys } from "../lib/editor-keys.ts";
import { useEditorSession, useSessionField } from "../lib/editor-session.ts";
import { redoable, undoable } from "../lib/history.ts";
import { LiveState } from "../lib/live.ts";
import { chatSelection } from "../lib/models.ts";
import { renderedName } from "../lib/render.ts";
import { pinsOn } from "../lib/requests.ts";
import { askingOf, NO_RUN, reduceRun, type LiveRun } from "../lib/run.ts";
import { NO_TARGET, withoutRange, withRange, withRegion } from "../lib/target.ts";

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
  const [run, setRun] = useState<LiveRun>(NO_RUN);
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

  const { target, ghost, loop, setLoop, point, clear, retarget, show, pick, applied } =
    useSelection(player, files, media, film);

  const selectRange = (from: number, to?: number) =>
    point((current) => withRange(current, from, to, playback.fps));

  const page = useStoryPage(item, run, editing || versionView.open || !!preview);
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

  useEffect(
    () => onAgentRun(id, (message) => setRun((current) => reduceRun(current, message))),
    [id],
  );

  const clearSubmitted = () => point((current) => (current === target ? NO_TARGET : current));
  const focusComposer = () => inputRef.current?.focus({ preventScroll: true });

  function attachToChat(dropped: ReadonlyArray<DroppedFile>) {
    chatFiles.add(dropped);
    focusComposer();
  }

  const replyTimes: ReplyTimes | undefined =
    video && !page
      ? {
          duration: playback.duration,
          onPick: (from, to) => {
            retarget(withRange(NO_TARGET, from, to, playback.fps));
            focusComposer();
          },
        }
      : undefined;

  function edit(command: EditCommand) {
    if (item === undefined || running || editing || preview || page) return;

    const entry = command === "undo" ? undoable(item.history) : redoable(item.history);

    if (Option.isSome(entry)) history.step(command, item.id);
  }

  useEditCommands(edit);

  usePlaybackKeys({
    player,
    video: video && !page,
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
  const inEditor = editing || !!page;

  const steering =
    running &&
    agent !== "queue" &&
    agent !== "opencode" &&
    (!latest || (latest.agent === agent && latest.model === picks[agent].model));

  return (
    <>
      <InTitleBar>
        <Toolbar
          live={filmError ? undefined : live}
          item={item}
          editing={inEditor || preview !== undefined}
          planning={!!page}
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
      <ItemDock
        planning={
          page
            ? {
                page,
                item,
                onItem: setData,
                onRun: setRun,
                agent,
                settings: picks[agent],
                busy: running,
              }
            : undefined
        }
        attention={!!askingOf(run)}
        stage={
          page ? (
            <StoryStage />
          ) : (
            <>
              <CompositionBar
                doc={preview ? undefined : live}
                clips={clips}
                error={filmError}
                onFilm={onFilm}
                player={player}
                onSelect={(from, to) => {
                  point(() => withRange(NO_TARGET, from, to, playback.fps));
                  setLoop(true);
                  player.setLoop({ start: from, end: to });
                  player.playFrom(from);
                }}
              />
              {media === undefined ? (
                <NoMedia
                  item={item}
                  run={run}
                  view={renderView}
                  onItem={setData}
                  onUploaded={setMediaName}
                />
              ) : (
                <>
                  {preview === undefined ? (
                    <SampleGuideCard guide={guide} />
                  ) : (
                    <PreviewBar
                      item={item}
                      version={preview}
                      running={running}
                      onRestore={() =>
                        versionView.restore((version) => history.restore(item.id, version))
                      }
                      onClose={() => versionView.show(undefined)}
                    />
                  )}
                  <RenderFrame
                    view={renderView}
                    ratio={ratio ?? 9 / 16}
                    previous={
                      !live &&
                      renderView.render?.status === "running" &&
                      Option.contains(renderedName(renderView.render, item.dir), media.name)
                    }
                  >
                    <Stage
                      clips={clips}
                      media={media}
                      live={live}
                      player={player}
                      src={videoSrc ?? versionView.src(item, media)}
                      poster={playback.cached?.poster}
                      kind={media.kind}
                      ratio={ratio}
                      region={preview === undefined ? target.region : undefined}
                      ghost={preview === undefined ? ghost?.region : undefined}
                      onRegion={(region) => point((current) => withRegion(current, region))}
                      ask={{
                        item,
                        agent,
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
                              live?.revision,
                            ),
                            setData,
                            setRun,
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
                      }}
                      onAttach={attachToChat}
                      pins={pins}
                      onPin={(feedback) => {
                        show(feedback);
                        setTab("chat");
                      }}
                      drawable={preview === undefined}
                    />
                  </RenderFrame>
                  {video ? (
                    <>
                      <Timeline
                        live={live}
                        player={player}
                        src={versionView.src(item, media)}
                        playback={playback}
                        target={clips.target}
                        ghost={ghost}
                        onRange={selectRange}
                        onMarked={() => {
                          if (!editing) focusComposer();
                        }}
                        onUnmarked={() => point(withoutRange)}
                        pins={pins}
                      />
                      <Transport
                        fps={playback.fps}
                        onRange={selectRange}
                        duration={playback.duration}
                        player={player}
                        target={clips.target}
                        loop={loop}
                        onLoop={setLoop}
                      />
                    </>
                  ) : (
                    <p className="text-center text-xs text-muted-foreground">{t.item.imageHint}</p>
                  )}
                </>
              )}
              {item.sequence !== undefined && preview === undefined ? (
                <SceneStrip
                  key={item.sequence.batch}
                  item={item}
                  track={item.sequence}
                  media={rendered}
                  target={target}
                  onRefresh={(name) => {
                    player.pause();
                    clear();
                    setMediaName(name);
                    player.seek(0);
                    reload();
                  }}
                />
              ) : null}
            </>
          )
        }
        // A strip shows once it holds something to choose from: a second file, or a file kept for agents.
        strips={{
          media:
            page || media === undefined || files.length < 2 ? undefined : (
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
                        onRun={setRun}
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
                blocked={editing || preview !== undefined || (!page && !!target.lost)}
                reuse={reuse}
                item={item}
                media={preview ? rendered : media}
                revision={preview ? undefined : live?.revision}
                prepare={clips.prepare}
                hasContent={media !== undefined}
                target={page ? NO_TARGET : target}
                statuses={statuses}
                agent={agent}
                steering={steering}
                picks={picks}
                onPick={pickModel}
                run={run}
                inputRef={inputRef}
                files={chatFiles}
                onItem={setData}
                onRun={setRun}
                onClearTarget={clearSubmitted}
                onSent={() => {
                  setTab("chat");

                  if (!page) session.set("storyPick", undefined);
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
      <ShortcutsDialog open={shortcuts} onOpenChange={setShortcuts} />
    </>
  );
}
