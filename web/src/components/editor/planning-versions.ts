import type { Planning, PlanVersion } from "../../../../src/core/planning.ts";
import type { ItemDetail } from "../../api.ts";
import type { EditorSession } from "../../lib/editor-session.ts";
import { changePlanning } from "../../lib/legacy-planning.ts";
import { sendFailed } from "../../lib/notify.ts";
import type { CreativePage } from "./creative-page.ts";
import { navigation, stillAt } from "./pick-identity.ts";

interface VersionWriter {
  readonly flush: () => Promise<void>;
  readonly update: (book: Planning) => void;
  readonly clear: () => void;
}

export type VersionAction = "select" | "checkpoint" | "discard" | "fork";

/** Opening a version, and choosing, checkpointing, discarding or copying the one on the page. */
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
    session.set("storyPick", { id: version.feedbackId, index: version.index, version: version.id });
  }

  async function select(kind: VersionAction, target = page.key) {
    if (!page.version || session.get("sending")) return;
    const asked = navigation(session);
    session.set("sending", true);

    try {
      if (kind === "fork") {
        if (page.kind !== "board" && page.kind !== "outline") return;

        const value =
          page.kind === "board"
            ? { kind: page.kind, plan: page.plan }
            : { kind: page.kind, outline: page.outline };

        const copy = await changePlanning(item, { kind, base: page.key, value });
        writer.update(copy);
        writer.clear();

        if (stillAt(session, asked)) show(copy.versions.at(-1)!);

        return;
      }

      await writer.flush();

      const latest = await changePlanning(item, {
        kind,
        base: target,
        expected: kind === "select" ? (page.book.current ?? null) : (page.saved?.token ?? null),
      });

      writer.update(latest);
      writer.clear();

      if (!stillAt(session, asked)) return;
      const next = latest.versions.find((v) => v.id === latest.current);

      if (next && kind !== "discard") show(next);
    } catch (error) {
      sendFailed(error);
    } finally {
      session.set("sending", false);
    }
  }

  return { show, select };
}
