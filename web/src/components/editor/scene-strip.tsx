import { CheckIcon, ClapperboardIcon, ScissorsIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import { SCENE_FILE, type SceneTrack } from "../../../../src/core/sceneSchema.ts";
import { api, fileUrl, type ItemDetail, type Media } from "../../api.ts";
import { href } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import { sendFailed } from "../../lib/notify.ts";
import type { Target } from "../../lib/target.ts";
import { formatTime } from "../../lib/time.ts";
import { useNearView } from "./history-preview.tsx";

export function SceneThumbnail({ src }: { src: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const near = useNearView(ref);

  return (
    <video
      ref={ref}
      src={near ? src + "#t=0.05" : undefined}
      muted
      playsInline
      preload="metadata"
      className="size-full object-cover"
      aria-hidden="true"
    />
  );
}

interface SceneStripProps {
  item: ItemDetail;
  track: SceneTrack;
  media: Media | undefined;
  target: Target;
  onRefresh: (name: string) => void;
}

export function SceneStrip({ item, track, media, target, onRefresh }: SceneStripProps) {
  const t = useMessages().scenes;
  const [pending, setPending] = useState<"trim" | "apply">();
  const selected = useRef<HTMLAnchorElement>(null);
  const { scenes, parent, batch } = track;
  const full = item.id === parent;
  const ready = scenes.filter((scene) => scene.version !== undefined);
  const chosen = scenes.find((scene) => scene.id === item.id);
  const changed = ready.filter((scene) => scene.changed).length;
  const { start, end } = target;
  const clip = media?.name === SCENE_FILE ? media : undefined;

  const cut =
    chosen !== undefined && clip !== undefined && start !== undefined && end !== undefined;

  const canApply =
    track.joined && !track.busy && ready.length === scenes.length && !scenes.some((s) => s.busy);

  const root = item.dir.slice(0, -item.id.length);
  const next = scenes.find((s) => s.version === undefined);
  const question = scenes.find((s) => s.asking && s.id !== item.id);

  useEffect(() => {
    const current = selected.current;

    if (!current?.parentElement) return;

    const observer = new ResizeObserver(() =>
      current.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );

    observer.observe(current.parentElement);

    return () => observer.disconnect();
  }, []);

  async function trim() {
    if (!cut || pending) return;
    setPending("trim");

    try {
      await api.trimScene(item.id, clip.mtime, start, end);
      onRefresh(SCENE_FILE);
      toast.success(t.trimmed);
    } catch (cause) {
      sendFailed(cause);
    } finally {
      setPending(undefined);
    }
  }

  async function apply() {
    if (!canApply || track.master === undefined || pending) return;
    setPending("apply");

    try {
      await api.applyScenes(
        parent,
        batch,
        track.master,
        scenes.flatMap((s) => (s.version === undefined ? [] : [s.version])),
      );
      toast.success(t.applied);

      if (full) onRefresh(track.output);
      else location.hash = href("item", parent);
    } catch (cause) {
      sendFailed(cause);
    } finally {
      setPending(undefined);
    }
  }

  const notice = !track.active
    ? t.older
    : track.conflict
      ? t.conflict
      : !track.joined && !track.rendering && !track.busy
        ? t.paused
        : changed > 0 && !canApply
          ? t.saved
          : full && ready.length > 0 && !track.joined
            ? t.start
            : undefined;

  return (
    <section aria-label={t.title} className="flex min-w-0 shrink-0 flex-col gap-1.5">
      <div className="flex min-h-6 min-w-0 items-center gap-2 text-xs">
        <span className="shrink-0 font-medium">{t.title}</span>
        <span className="text-muted-foreground tabular-nums" aria-live="polite">
          {ready.length}/{scenes.length}
        </span>
        {question ? (
          <a
            href={href("item", question.id)}
            className="truncate rounded-md px-1 text-brand hover:bg-muted"
          >
            {question.title} · {t.asking}
          </a>
        ) : notice ? (
          <span title={notice} className="truncate text-muted-foreground">
            {notice}
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          {cut && track.active ? (
            <Button
              variant="outline"
              size="xs"
              disabled={chosen.busy || pending !== undefined}
              onClick={() => void trim()}
            >
              {pending === "trim" ? <Spinner /> : <ScissorsIcon data-icon="inline-start" />}
              {t.trim}
            </Button>
          ) : null}
          {!cut && changed > 0 && canApply && track.active && !track.conflict ? (
            <Button size="xs" disabled={pending !== undefined} onClick={() => void apply()}>
              {pending === "apply" ? <Spinner /> : <CheckIcon data-icon="inline-start" />}
              {t.apply(changed)}
            </Button>
          ) : null}
        </div>
      </div>
      <nav className="flex min-w-0 gap-1 overflow-x-auto py-0.5" aria-label={t.title}>
        <a
          href={href("item", parent)}
          aria-current={full ? "page" : undefined}
          className={cn(
            "flex shrink-0 flex-col items-center justify-center gap-1 rounded-2xl px-3 text-xs focus-visible:bg-muted focus-visible:ring-1 focus-visible:ring-inset",
            full ? "bg-muted ring-1 ring-selection ring-inset" : "hover:bg-muted/50",
          )}
        >
          <ClapperboardIcon className="size-4" />
          {t.full}
        </a>
        {scenes.map((scene, index) => {
          const current = scene.id === item.id;
          const making = track.rendering && next === scene;

          const status = scene.asking
            ? t.asking
            : scene.busy
              ? t.editing
              : scene.changed
                ? t.changed
                : undefined;

          const label =
            scene.version === undefined ? (making ? t.making : t.waiting) : (status ?? t.edit);

          const content = (
            <>
              <span className="flex h-11 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-xs text-muted-foreground tabular-nums">
                {scene.version !== undefined ? (
                  <SceneThumbnail
                    src={fileUrl(root + scene.id + "/" + SCENE_FILE, scene.version)}
                  />
                ) : making ? (
                  <Spinner />
                ) : (
                  index + 1
                )}
              </span>
              <span className="flex min-w-0 flex-col gap-1 text-left text-xs">
                <span className="truncate font-medium">{scene.title}</span>
                <span
                  className={cn(
                    "truncate tabular-nums",
                    scene.asking || scene.changed ? "text-brand" : "text-muted-foreground",
                  )}
                >
                  {scene.version === undefined || status
                    ? label
                    : `${formatTime(scene.start)} – ${formatTime(scene.start + scene.duration)}`}
                </span>
              </span>
            </>
          );

          const css = "flex min-w-0 w-40 shrink-0 items-center gap-2 rounded-2xl p-1.5";
          const title = t.label(index + 1, scene.title, label);

          return scene.version === undefined ? (
            <span key={scene.id} className={cn(css, "text-muted-foreground")} title={title}>
              {content}
            </span>
          ) : (
            <a
              key={scene.id}
              href={href("item", scene.id)}
              ref={current ? selected : undefined}
              title={title}
              aria-label={title}
              aria-current={current ? "page" : undefined}
              className={cn(
                css,
                "focus-visible:bg-muted focus-visible:ring-1 focus-visible:ring-inset",
                current ? "bg-muted ring-1 ring-selection ring-inset" : "hover:bg-muted/60",
              )}
            >
              {content}
            </a>
          );
        })}
      </nav>
    </section>
  );
}
