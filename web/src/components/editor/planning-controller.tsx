import { Option } from "effect";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import type { DraftValue, PlanVersion } from "../../../../src/core/planning.ts";
import { api, type AgentChoice, type ItemDetail, type ModelSettings } from "../../api.ts";
import { useMessages } from "../../i18n/index.ts";
import { actionFor, chatAction, newestPlanning, type CreativeRequest } from "../../lib/creative.ts";
import { useEditorSession, useSessionField } from "../../lib/editor-session.ts";
import { sendFailed } from "../../lib/notify.ts";
import { draftWriter } from "../../lib/planning-save.ts";
import type { OnRun } from "../../lib/run.ts";
import { followShots, type StoryboardEdit, type StoryTarget } from "../../lib/storyboard.ts";
import { attachedReferences } from "./attachments.tsx";
import { sendRequest } from "./composer.tsx";
import type { CreativePage } from "./creative-page.ts";
import { PlanningContext } from "./planning-context.ts";

export interface PlanningProps {
  page: CreativePage;
  item: ItemDetail;
  onItem: (item: ItemDetail) => void;
  onRun: OnRun;
  agent: AgentChoice;
  settings: ModelSettings;
  busy: boolean;
}

type Payload = { creative: CreativeRequest } | { storyboard: StoryboardEdit };

export function usePlanningController({
  page,
  item,
  onItem,
  onRun,
  agent,
  settings,
  busy,
}: PlanningProps) {
  const { creative: c, story } = useMessages();
  const session = useEditorSession();
  const [, pick] = useSessionField("storyPick");
  const [, setTab] = useSessionField("tab");
  const [sending, setSending] = useSessionField("sending");
  const [paths, setPaths] = useSessionField("attachments");
  const [uploading] = useSessionField("uploading");
  const attachments = attachedReferences(item, paths).map((ref) => ref.path);
  const [writer] = useState(() => draftWriter(session, item, page.key, onItem));
  const save = useSyncExternalStore(writer.subscribe, writer.read);
  const disabled = busy || sending || page.pending || uploading > 0;
  const [initial] = useState(page.saved);
  useEffect(() => {
    writer.resume(initial);

    const saveNow = () => {
      void writer.flush().catch(() => {});
    };

    window.addEventListener("pagehide", saveNow);

    return () => {
      window.removeEventListener("pagehide", saveNow);
      saveNow();
    };
  }, [writer, initial]);

  function change(value: DraftValue) {
    writer.queue(value);

    if (value.kind === "ideas")
      pick({ id: page.feedback.id, index: 0, version: page.key, selected: value.selected });
    else if (page.version && !session.get("storyPick")?.version) show(page.version);
  }

  async function submit(body: string, payload: Payload) {
    if (disabled || session.get("sending")) return false;
    const current = session.get("storyPick");
    setSending(true);

    try {
      await writer.flush();

      const sent = await sendRequest(
        item,
        { body, agent, ...settings, delivery: "queue", ...payload, attachments },
        (next, id) => {
          if ("storyboard" in payload) session.rememberRequest(page.key);
          onItem(
            next.planning
              ? { ...next, planning: newestPlanning(session.item?.planning, next.planning) }
              : next,
          );

          if (attachments.length)
            setPaths((existing) => existing.filter((path) => !attachments.includes(path)));

          if (session.get("storyPick") !== current) return;
          pick(
            "creative" in payload && payload.creative.kind === "produce" ? null : { id, index: 0 },
          );
          setTab("chat");
        },
        onRun,
      );

      return sent === "item";
    } finally {
      setSending(false);
    }
  }

  function revise(body: string, target: StoryTarget) {
    if (page.kind !== "board") return Promise.resolve(false);
    const { plan } = page;
    const matched = followShots(plan.shots, target);

    if (Option.isNone(matched)) return Promise.reject(new Error(c.lost));

    return submit(body.trim() || story.colorBody, {
      storyboard: {
        parent: page.creative.parent ?? page.feedback.id,
        ...(page.creative.base && { base: page.creative.base }),
        plan,
        ...matched.value,
      },
    });
  }

  function act(kind: CreativeRequest["kind"], body: string) {
    const avoid =
      kind === "ideas"
        ? page.book.versions.flatMap((v) =>
            v.value.kind === "ideas" ? v.value.ideas.map((i) => i.title) : [],
          )
        : [];

    const creative = actionFor(page.creative, kind, avoid);

    return submit(body, { creative });
  }

  function show(version: PlanVersion) {
    pick({ id: version.feedbackId, index: version.index, version: version.id });
  }

  async function select(kind: "select" | "checkpoint" | "discard" | "fork", target = page.key) {
    if (!page.version || session.get("sending")) return;
    const current = session.get("storyPick");
    setSending(true);

    try {
      if (kind === "fork") {
        if (page.kind !== "board" && page.kind !== "outline") return;

        const value =
          page.kind === "board"
            ? { kind: page.kind, plan: page.plan }
            : { kind: page.kind, outline: page.outline };

        const copy = await api.changePlanning(item.id, { kind, base: page.key, value });
        writer.update(copy);
        writer.clear();

        if (session.get("storyPick") === current) show(copy.versions.at(-1)!);

        return;
      }

      await writer.flush();

      const latest = await api.changePlanning(item.id, {
        kind,
        base: target,
        expected: kind === "select" ? (page.book.current ?? null) : (page.saved?.token ?? null),
      });

      writer.update(latest);
      writer.clear();

      if (session.get("storyPick") !== current) return;
      const next = latest.versions.find((v) => v.id === latest.current);

      if (next && kind !== "discard") show(next);
    } catch (error) {
      sendFailed(error);
    } finally {
      setSending(false);
    }
  }

  const chat = (body: string) => submit(body, { creative: chatAction(page.creative, body) });
  const retry = () => submit(page.feedback.body, { creative: page.creative });

  const make = (instruction?: string) =>
    act("produce", instruction?.trim() ? c.makeBody + "\n" + instruction.trim() : c.makeBody);

  const close = () => pick(null);

  return {
    page,
    agent,
    disabled,
    change,
    revise,
    act,
    make,
    close,
    retry,
    show,
    select,
    chat,
    attachments,
    save,
    writer,
  };
}

export function PlanningProvider({
  options,
  children,
}: {
  options: PlanningProps;
  children: ReactNode;
}) {
  const planning = usePlanningController(options);

  return <PlanningContext value={planning}>{children}</PlanningContext>;
}
