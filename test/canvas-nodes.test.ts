import { expect, test } from "bun:test";

import type { PlanVersion, Planning } from "../src/core/planning.ts";
import type { Concept, Shot } from "../src/core/storyboard.ts";
import { buildCanvasNodes, rowNodeId } from "../web/src/components/editor/canvas-nodes.ts";
import type { StorySend } from "../web/src/lib/story-machine.ts";
import { timeline } from "../web/src/lib/storyboard.ts";

const shot = (id: string, line = ""): Shot => ({
  id,
  seconds: 3,
  sketch: "🌙",
  visual: `${id} visual`,
  line,
  purpose: `${id} purpose`,
});

const plan = (title: string, shots: readonly Shot[]): Concept => ({
  title,
  why: "Why",
  shots: [...shots],
});

const board = (
  id: string,
  fields: {
    readonly plan: Concept;
    readonly parent?: string;
    readonly manual?: true;
    readonly origin?: PlanVersion["origin"];
  },
): PlanVersion => {
  const { plan: concept, parent, manual, origin } = fields;

  return {
    id,
    feedbackId: id.replace(/^v/, "f"),
    index: 0,
    at: "2026-12-18T00:00:00.000Z",
    ...(parent !== undefined && { parent }),
    ...(manual !== undefined && { manual }),
    ...(origin !== undefined && { origin }),
    value: { kind: "board", plan: concept },
  };
};

const dispatch: StorySend = () => {};

test("the working row is the row on the current version, not the viewed row", () => {
  const baseShots = [shot("cut-1"), shot("cut-2")];
  const base = board("v7", { plan: plan("Return", baseShots) });

  const edit = board("v9", {
    plan: plan("Return", [baseShots[0]!, shot("cut-2", "(대사 없음 · 오르골만)")]),
    parent: "v7",
    manual: true,
    origin: "edit",
  });

  const film = board("v10", {
    plan: plan("영상에서 가져온 콘티", baseShots),
    parent: "v7",
    manual: true,
    origin: "film",
  });

  const book: Planning = {
    version: 1,
    created: "2026-12-18T00:00:00.000Z",
    current: "v9",
    versions: [base, edit, film],
    drafts: [],
  };

  const shown = plan("영상에서 가져온 콘티", baseShots);

  const { nodes } = buildCanvasNodes({
    canvas: {
      items: [
        { id: "main", kind: "row", x: 0, y: 0, version: "v9" },
        { id: "film", kind: "row", x: 0, y: 440, version: "v10" },
      ],
    },
    book,
    pageKey: "v10",
    plan: shown,
    shown,
    beats: timeline(shown.shots),
    editing: false,
    locked: false,
    blocked: false,
    pan: false,
    comparing: false,
    previewing: false,
    updated: false,
    index: 0,
    selection: undefined,
    selectedItems: [],
    selectItem: () => {},
    edit: undefined,
    choose: () => {},
    cancel: () => {},
    dispatch,
    change: () => {},
    refit: () => {},
  });

  const rows = nodes.filter((node) => node.type === "row");
  const main = rows.find((node) => node.id === rowNodeId("main"));
  const viewed = rows.find((node) => node.id === rowNodeId("film"));

  expect(main?.data.working).toBe(true);
  expect(main?.data.kind).toBe("inactive");
  expect(viewed?.data.working).toBe(false);
  expect(viewed?.data.kind).toBe("active");
});
