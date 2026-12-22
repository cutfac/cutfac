import type { PlanVersion } from "../../../../src/core/planning.ts";
import type { ItemDetail } from "../../api.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import { itemStore } from "../../lib/item-store.ts";
import { sendFailed } from "../../lib/notify.ts";
import { changePlanning } from "../../lib/planning-lane.ts";
import type { CreativePage } from "./creative-page.ts";
import { landResult } from "./open-editor.ts";
import { versionPick } from "./pick-identity.ts";

interface VersionWriter {
  readonly flush: () => Promise<string | null | undefined>;
  readonly generation: () => number;
  readonly clear: (generation: number) => void;
}

export type VersionAction = "select" | "checkpoint" | "discard" | "fork";

/**
 * Opening a version, and choosing, checkpointing, discarding or copying the one on the page.
 * A confirmed action names the draft it was asked about as `shown`, so one that arrives while the
 * dialog is open is not the one it removes.
 */
export function planningVersions({
  page,
  item,
  session,
  writer,
}: {
  readonly page: CreativePage;
  readonly item: ItemDetail;
  readonly session: EditorSession;
  readonly writer: VersionWriter;
}) {
  function show(version: PlanVersion) {
    session.set("storyPick", versionPick(version));
  }

  async function select(kind: VersionAction, target = page.key, shown?: string | null) {
    if (!page.version || session.get("sending")) return;

    if (kind === "select") session.navigation.pick();
    const { unchanged } = session.navigation.capture();
    const store = itemStore(item.id, item);
    const ticket = store.ticket();
    const started = writer.generation();
    session.set("sending", true);

    const follow = (version: PlanVersion) => {
      const pick = versionPick(version);

      return landResult(item, () =>
        unchanged() ? { needs: pick, go: () => session.follow(pick) } : undefined,
      );
    };

    try {
      if (kind === "fork") {
        if (page.kind !== "board" && page.kind !== "outline") return;

        const value =
          page.kind === "board"
            ? { kind: page.kind, plan: page.plan }
            : { kind: page.kind, outline: page.outline };

        const copy = await changePlanning(
          item,
          { kind, base: page.key, value },
          {
            matches: (answer, current) =>
              answer.versions.at(-1)?.id === current.versions.at(-1)?.id,
          },
        );

        if (!copy) return;
        writer.clear(started);

        await follow(copy.versions.at(-1)!);

        return;
      }

      const seenCurrent = page.book.current ?? null;
      const saved = page.book.drafts.find((d) => d.base === target)?.token ?? null;
      const seenDraft = shown === undefined ? saved : shown;
      const flushed = await writer.flush();
      await store.settled();

      if (!store.current(ticket) || writer.generation() !== started) return;

      const expected =
        kind === "select"
          ? seenCurrent
          : target === page.key && flushed !== undefined
            ? flushed
            : seenDraft;

      const latest = await changePlanning(
        item,
        { kind, base: target, expected },
        {
          matches: (answer, current) => answer.current === current.current,
        },
      );

      if (!latest) return;
      writer.clear(started);

      const next = latest.versions.find((v) => v.id === latest.current);

      if (next && kind !== "discard") await follow(next);
    } catch (error) {
      sendFailed(error);
    } finally {
      const currentOwner = store.data ? store.data.doc.created : session.snapshot()?.created;

      if (store.current(ticket) || currentOwner === item.doc.created) session.set("sending", false);
    }
  }

  return { show, select };
}
