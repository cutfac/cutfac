import { Effect } from "effect";

import type { Composition } from "../src/core/composition.ts";
import { revisionFile } from "../src/core/compositionRevision.ts";
import type { Pitch } from "../src/core/creative.ts";
import { fileKey } from "../src/core/fileName.ts";
import type { HistoryDoc, MediaVersion } from "../src/core/historySchema.ts";
import { createItem } from "../src/core/items.ts";
import type { PlanDraft, Planning, PlanVersion } from "../src/core/planning.ts";
import { ItemDoc, type Feedback } from "../src/core/schema.ts";
import type { Concept } from "../src/core/storyboard.ts";
import { Workspace } from "../src/core/workspace.ts";
import { runAudit } from "../tools/production-provenance-audit.ts";
import type { AuditReport } from "../tools/production-provenance-core.ts";

export const idea = (title: string): Pitch => ({
  title,
  hook: `hook ${title}`,
  premise: `premise ${title}`,
  why: `why ${title}`,
  seconds: 5,
});

export const shot = (id: string, line = ""): Concept["shots"][number] => ({
  id,
  seconds: 2,
  sketch: "x",
  visual: "visual",
  line,
  purpose: "purpose",
});

export const boardPlan = (title: string, shots: Concept["shots"]): Concept => ({
  title,
  why: "why",
  shots,
});

export const caption = (
  id: string,
  text: string,
): Composition["scenes"][number]["layers"][number] => ({
  id,
  kind: "text",
  x: 0,
  y: 0,
  text,
  size: 32,
  color: "#ffffff",
});

export const sceneOf = (
  id: string,
  options: {
    readonly frames?: number;
    readonly layers?: Composition["scenes"][number]["layers"];
  } = {},
): Composition["scenes"][number] => ({
  id,
  frames: options.frames ?? 30,
  background: "#000000",
  layers: options.layers ?? [],
});

export const filmOf = (fields: {
  readonly scenes: Composition["scenes"];
  readonly music?: string;
  readonly width?: number;
}): Composition => ({
  version: 1,
  output: "[9x16] test.mp4",
  width: fields.width ?? 144,
  height: 256,
  fps: { num: 24, den: 1 },
  ...(fields.music !== undefined && { music: { src: fields.music } }),
  scenes: fields.scenes,
});

export const fb = (id: string, at: string, extra: Partial<Feedback> = {}): Feedback => ({
  id,
  at,
  body: "Make it",
  author: "you",
  status: "resolved",
  ...extra,
});

export const ideasVersion = (
  id: string,
  feedbackId: string,
  titles: ReadonlyArray<string>,
): PlanVersion => {
  const [first, ...rest] = titles;

  if (first === undefined) throw new Error("Ideas need a title");

  return {
    id,
    feedbackId,
    index: 0,
    at: "2026-01-01T00:00:00.000Z",
    value: { kind: "ideas", ideas: [idea(first), ...rest.map(idea)] },
  };
};

export const boardVersion = (id: string, feedbackId: string, plan: Concept): PlanVersion => ({
  id,
  feedbackId,
  index: 0,
  at: "2026-01-01T00:00:00.000Z",
  value: { kind: "board", plan },
});

export interface SaveInput {
  readonly feedbackId?: string;
  readonly revision: string;
  readonly film: Composition;
  readonly history?: boolean;
}

export interface FixtureInput {
  readonly feedback: ReadonlyArray<Feedback>;
  readonly versions: ReadonlyArray<PlanVersion>;
  readonly drafts?: ReadonlyArray<PlanDraft>;
  readonly canvas?: Planning["canvas"];
  readonly saves: ReadonlyArray<SaveInput>;
}

export const setup = Effect.fnUntraced(function* (input: FixtureInput) {
  const ws = yield* Workspace;
  const item = yield* createItem({ title: "Fixture" });

  const doc: ItemDoc = {
    title: item.doc.title,
    status: "drafting",
    sources: [],
    feedback: input.feedback,
    sessions: {},
    ...(item.doc.created !== undefined && { created: item.doc.created }),
    ...(item.doc.updated !== undefined && { updated: item.doc.updated }),
  };

  yield* ws.writeYaml(`${item.dir}/item.yaml`, ItemDoc, doc);

  const current = input.versions.at(-1)?.id;

  const planning: Planning = {
    version: 1,
    created: item.doc.created ?? "",
    versions: input.versions,
    drafts: input.drafts ?? [],
    ...(input.canvas !== undefined && { canvas: input.canvas }),
    ...(current !== undefined && { current }),
  };

  yield* ws.writeText(`${item.dir}/planning.json`, JSON.stringify(planning));

  const historyVersions: Array<MediaVersion> = [];

  for (const [index, save] of input.saves.entries()) {
    yield* ws.writeText(
      `${item.dir}/${revisionFile(save.revision)}`,
      JSON.stringify({ film: save.film }),
    );

    if (save.history === false) continue;
    historyVersions.push({
      id: `hv-${index}`,
      media: "[9x16] test.mp4",
      file: revisionFile(save.revision),
      revision: save.revision,
      at: "2026-01-01T00:00:00.000Z",
      size: 0,
      cause: "edit",
      ...(save.feedbackId !== undefined && { feedbackId: save.feedbackId }),
    });
  }

  const history: HistoryDoc = { cursor: 0, entries: [], versions: historyVersions, heads: {} };

  yield* ws.writeText(`${item.dir}/history/history.yaml`, JSON.stringify(history));

  for (const entry of input.feedback) {
    if (entry.creative?.kind !== "produce") continue;

    yield* ws.writeText(
      `${item.dir}/history/planning/${fileKey(entry.id)}.json`,
      JSON.stringify({
        version: 1,
        feedbackId: entry.id,
        at: entry.at,
        body: entry.body,
        ...(entry.attachments !== undefined && { attachments: entry.attachments }),
        creative: entry.creative,
      }),
    );
  }

  return item;
});

export const auditOf = (item: string, feedback: string, avoid: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const ws = yield* Workspace;

    return yield* runAudit({ workspace: ws.root, item, feedback, avoid, json: false });
  });

export const statusOf = (report: AuditReport, rule: string) =>
  report.rules.find((entry) => entry.rule === rule)?.status;

export const evidenceOf = (report: AuditReport, rule: string) =>
  report.rules.find((entry) => entry.rule === rule)?.evidence ?? [];

export const boardCase = (
  feedback: ReadonlyArray<Feedback>,
  saves: ReadonlyArray<SaveInput>,
  shots: ReadonlyArray<ReturnType<typeof shot>>,
) =>
  setup({
    feedback,
    versions: [boardVersion("board/0/result", "f-base", boardPlan("Board", shots))],
    saves,
  });

export const adoptFeedback = (
  shots: ReadonlyArray<ReturnType<typeof shot>>,
  revision: string,
): ReadonlyArray<Feedback> => {
  const plan = boardPlan("Board", shots);

  const production = fb("f-prod", "2026-01-01T00:01:00.000Z", {
    creative: {
      kind: "produce",
      parent: "f-base",
      base: "board/0/result",
      plan,
      adopt: { shots: ["shot-1"], revision },
    },
  });

  return [fb("f-base", "2026-01-01T00:00:00.000Z", { creative: { kind: "board" } }), production];
};
