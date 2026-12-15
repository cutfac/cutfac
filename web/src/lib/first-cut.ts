import { Option } from "effect";

import { DRAFT_FRAME } from "../../../src/core/renderProgress.ts";
import { isoMillis } from "../../../src/core/time.ts";
import type { ItemDetail } from "../api.ts";
import type { Messages } from "../i18n/index.ts";
import { agentTitle } from "./models.ts";
import type { RenderState } from "./render.ts";
import { askingOf, toolKind, type LiveRun } from "./run.ts";

interface Shot {
  readonly time: string;
  readonly text: string;
}

const TIME = /\d+:\d+(?:\.\d+)?|\d+(?:\.\d+)?[s초]/;

const STAMP = new RegExp(
  String.raw`^\[?(${TIME.source})(?:\s*[-–—]\s*(?:${TIME.source}))?\]?(?=\s|$|[-–—:])`,
);

/** The skill asks for one beat per line. Keep untimed lines, too, without guessing their times. */
export function shotsOf(markdown: string): Shot[] {
  const shots: Shot[] = [];

  for (const raw of markdown.split("\n")) {
    const line = raw
      .trim()
      .replace(/^([-*+] |\d+[.)] )/, "")
      .replaceAll("**", "")
      .replaceAll("`", "");

    if (line === "" || line.startsWith("#") || /^[-:| ]+$/.test(line)) continue;

    const cells = line
      .split("|")
      .map((cell) => cell.trim())
      .filter(Boolean);

    const first = cells[0] ?? "";
    const timed = STAMP.exec(first);

    if (cells.length > 1 && timed === null) continue;

    const text = (
      cells.length > 1 ? cells.slice(1).join(" · ") : first.slice(timed?.[0].length ?? 0)
    )
      .replace(/^\s*[-–—:]\s*/, "")
      .trim();

    if (text !== "") shots.push({ time: timed?.[1] ?? "", text });
  }

  return shots;
}

export function draftStill(item: Pick<ItemDetail, "draftFrame" | "dir">, since: number) {
  return Option.fromUndefinedOr(item.draftFrame).pipe(
    Option.filter((mtime) => since > 0 && mtime >= since),
    Option.map((version) => ({ file: `${item.dir}/${DRAFT_FRAME}`, version })),
  );
}

export function runStart(item: ItemDetail, run: LiveRun) {
  const request = item.doc.feedback.findLast((f) =>
    run.subject === undefined ? f.run?.status === "running" : f.id === run.subject,
  );

  return isoMillis(request?.run?.startedAt ?? request?.baseline ?? request?.at ?? "");
}

export function draftStatus(
  run: LiveRun,
  render: RenderState | undefined,
  shell: boolean,
  t: Messages,
) {
  const agent = agentTitle(Option.fromUndefinedOr(run.agent), t);
  const asking = askingOf(run);

  if (asking !== undefined) return t.item.asking(agent, asking === "question");

  if (render?.status === "running") {
    if (render.progress.stage === "frames") return t.item.drawing;

    if (render.progress.stage === "encoding") return t.item.encoding;

    return t.render.rendering;
  }

  if (shell) return t.render.rendering;

  if (render?.status === "done") return t.item.opening;

  if (run.compacting) return t.chat.compacting;
  const last = run.steps.at(-1);

  if (last?.kind === "tool") {
    const kind = toolKind(last.name);

    if (kind === "read" || kind === "search") return t.item.reading;

    if (kind === "edit") return t.item.editing(agent);
  }

  return t.item.making(agent);
}
