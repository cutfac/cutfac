import { expect, test } from "bun:test";

import { Effect } from "effect";

import {
  checkLines,
  findLeaks,
  walkLineage,
  type FilmString,
  type LineageFeedback,
  type LineageVersion,
} from "../tools/production-provenance-core.ts";
import { testEffect } from "./effect.ts";
import {
  adoptFeedback,
  auditOf,
  boardCase,
  boardPlan,
  boardVersion,
  caption,
  evidenceOf,
  fb,
  filmOf,
  idea,
  ideasVersion,
  sceneOf,
  setup,
  shot,
  statusOf,
} from "./productionProvenanceFixtures.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace("provenance"));

test("lineage collects picked ideas and unselected alternatives along the chosen version chain", () => {
  const versions: ReadonlyArray<LineageVersion> = [
    {
      id: "v-ideas",
      feedbackId: "f-ideas",
      kind: "ideas",
      ideaTitles: ["A", "B", "C"],
    },
    {
      id: "v-outline",
      feedbackId: "f-outline",
      parent: "v-ideas",
      kind: "outline",
      ideaTitles: [],
    },
    {
      id: "v-board-0",
      feedbackId: "f-board",
      parent: "v-outline",
      kind: "board",
      ideaTitles: [],
    },
    {
      id: "v-board-1",
      feedbackId: "f-board",
      parent: "v-outline",
      kind: "board",
      ideaTitles: [],
    },
    {
      id: "v-film",
      feedbackId: "f-old-production",
      parent: "v-board-1",
      kind: "board",
      ideaTitles: [],
    },
    {
      id: "v-edit",
      feedbackId: "f-edit",
      parent: "v-film",
      kind: "board",
      ideaTitles: [],
    },
  ];

  const feedbacks: ReadonlyArray<LineageFeedback> = [
    { id: "f-ideas", creative: { kind: "ideas", ideaTitles: [] } },
    {
      id: "f-outline",
      creative: { kind: "outline", parent: "f-ideas", base: "v-ideas", ideaTitles: ["B"] },
    },
    {
      id: "f-board",
      creative: { kind: "board", parent: "f-outline", base: "v-outline", ideaTitles: ["B"] },
    },
    {
      id: "f-old-production",
      creative: { kind: "produce", parent: "f-board", base: "v-board-1", ideaTitles: ["B"] },
    },
    { id: "f-edit", storyboard: { parent: "f-old-production", base: "v-film" } },
  ];

  const lineage = walkLineage(versions, feedbacks, "v-edit");

  expect(lineage.versionIds).toEqual(["v-edit", "v-film", "v-board-1", "v-outline", "v-ideas"]);
  expect(lineage.feedbackIds).toEqual([
    "f-edit",
    "f-old-production",
    "f-board",
    "f-outline",
    "f-ideas",
  ]);
  expect(lineage.pickedIdeas).toEqual([
    { title: "B", feedbackId: "f-old-production" },
    { title: "B", feedbackId: "f-board" },
    { title: "B", feedbackId: "f-outline" },
  ]);
  expect(lineage.unselectedIdeas).toEqual([
    { title: "A", versionId: "v-ideas" },
    { title: "C", versionId: "v-ideas" },
  ]);

  const fallback = walkLineage(
    [
      { id: "v-ideas", feedbackId: "f-ideas", kind: "ideas", ideaTitles: ["A", "B"] },
      { id: "v-result", feedbackId: "f-result", kind: "outline", ideaTitles: [] },
    ],
    [
      { id: "f-ideas", creative: { kind: "ideas", ideaTitles: [] } },
      { id: "f-result", creative: { kind: "outline", parent: "f-ideas", ideaTitles: ["A"] } },
    ],
    "v-result",
  );

  expect(fallback.versionIds).toEqual(["v-result", "v-ideas"]);
  expect(fallback.pickedIdeas).toEqual([{ title: "A", feedbackId: "f-result" }]);
  expect(fallback.unselectedIdeas).toEqual([{ title: "B", versionId: "v-ideas" }]);
});

test("line matching normalizes whitespace and reports kept, changed and missing lines", () => {
  const outcomes = checkLines(
    [
      { id: "s1", line: "hello\n  world" },
      { id: "s2", line: "hello world" },
      { id: "s3", line: "second line" },
      { id: "s4", line: "missing line" },
      { id: "s5", line: "   " },
      { id: "s6", line: "orphan line" },
      { id: "s7", line: "split caption" },
    ],
    [
      { id: "s1", texts: ["une autre", "hello world"] },
      { id: "s2", texts: ["Say hello world!"] },
      { id: "s3", texts: ["second attempt"] },
      { id: "s4", texts: [] },
      { id: "s7", texts: ["split", "caption"] },
    ],
  );

  expect(outcomes).toEqual([
    { shotId: "s1", line: "hello\n  world", status: "kept", matched: "hello world" },
    { shotId: "s2", line: "hello world", status: "changed", texts: ["Say hello world!"] },
    { shotId: "s3", line: "second line", status: "changed", texts: ["second attempt"] },
    { shotId: "s4", line: "missing line", status: "missing" },
    { shotId: "s6", line: "orphan line", status: "missing" },
    { shotId: "s7", line: "split caption", status: "kept", matched: "split caption" },
  ]);
});

test("leak scan matches unchosen references, unselected ideas, canvas notes and avoid phrases once", () => {
  const film: ReadonlyArray<FilmString> = [
    {
      sceneId: "s1",
      field: "layer[img].src",
      value: "artwork/cut/night.png",
      source: true,
    },
    {
      sceneId: "s1",
      field: "layer[img2].src",
      value: "artwork/cut/night.png",
      source: true,
    },
    {
      sceneId: "s1",
      field: "layer[chosen].src",
      value: "references/chosen/logo.png",
      source: true,
    },
    {
      sceneId: "s1",
      field: "layer[title].text",
      value: "the secret idea title appears",
      source: false,
    },
    {
      sceneId: "s2",
      field: "layer[note].text",
      value: "contains hidden note and FORBIDDEN words",
      source: false,
    },
    { sceneId: "s2", field: "scene.id", value: "s2", source: false },
  ];

  const findings = findLeaks({
    film,
    chosenReferences: ["references/chosen/logo.png"],
    unchosenReferences: ["references/sub/Night.png", "references/sub/logo.png"],
    unselectedIdeaTitles: ["Secret  Idea"],
    unselectedNotes: [{ id: "note-1", text: "Hidden\nNote" }],
    avoid: ["forbidden"],
  });

  expect(findings).toEqual([
    {
      kind: "reference",
      subject: "references/sub/Night.png",
      matched: "artwork/cut/night.png",
      where: "scene s1 layer[img].src",
    },
    {
      kind: "idea",
      subject: "Secret  Idea",
      matched: "the secret idea title appears",
      where: "scene s1 layer[title].text",
    },
    {
      kind: "note",
      subject: "note-1",
      matched: "contains hidden note and FORBIDDEN words",
      where: "scene s2 layer[note].text",
    },
    {
      kind: "avoid",
      subject: "forbidden",
      matched: "contains hidden note and FORBIDDEN words",
      where: "scene s2 layer[note].text",
    },
  ]);
});

it.effect("produce straight from an ideas version passes R2 and R3", () =>
  Effect.gen(function* () {
    const item = yield* setup({
      feedback: [
        fb("f-ideas", "2026-01-01T00:00:00.000Z", { creative: { kind: "ideas" } }),
        fb("f-prod", "2026-01-01T00:01:00.000Z", {
          creative: {
            kind: "produce",
            parent: "f-ideas",
            base: "ideas/0/result",
            ideas: [idea("First")],
          },
        }),
      ],
      versions: [ideasVersion("ideas/0/result", "f-ideas", ["First", "Second"])],
      drafts: [
        { base: "ideas/0/result", token: "draft-1", value: { kind: "ideas", selected: [0] } },
      ],
      saves: [
        {
          feedbackId: "f-prod",
          revision: "rev-saved",
          film: filmOf({ scenes: [sceneOf("shot-1")] }),
        },
      ],
    });

    const report = yield* auditOf(item.id, "f-prod");

    expect([statusOf(report, "R2"), statusOf(report, "R3")]).toEqual(["PASS", "PASS"]);
    expect(report.ok).toBe(true);
  }),
);

it.effect(
  "adopt fails on changed music, a non-adopted scene, or a missing confirmed revision",
  () =>
    Effect.gen(function* () {
      const music = yield* boardCase(
        adoptFeedback([shot("shot-1")], "rev-start"),
        [
          {
            revision: "rev-start",
            film: filmOf({ music: "sound/a.wav", scenes: [sceneOf("shot-1")] }),
            history: false,
          },
          {
            feedbackId: "f-prod",
            revision: "rev-saved",
            film: filmOf({ music: "sound/b.wav", scenes: [sceneOf("shot-1")] }),
          },
        ],
        [shot("shot-1")],
      );

      expect(statusOf(yield* auditOf(music.id, "f-prod"), "R6")).toBe("FAIL");

      const scene = yield* boardCase(
        adoptFeedback([shot("shot-1"), shot("shot-2")], "rev-start"),
        [
          {
            revision: "rev-start",
            film: filmOf({ scenes: [sceneOf("shot-1"), sceneOf("shot-2")] }),
            history: false,
          },
          {
            feedbackId: "f-prod",
            revision: "rev-saved",
            film: filmOf({ scenes: [sceneOf("shot-1"), sceneOf("shot-2", { frames: 60 })] }),
          },
        ],
        [shot("shot-1"), shot("shot-2")],
      );

      expect(statusOf(yield* auditOf(scene.id, "f-prod"), "R6")).toBe("FAIL");

      const missingRevision = yield* boardCase(
        adoptFeedback([shot("shot-1")], "rev-missing"),
        [
          {
            feedbackId: "f-base",
            revision: "rev-other",
            film: filmOf({ scenes: [sceneOf("shot-1")] }),
          },
          {
            feedbackId: "f-prod",
            revision: "rev-saved",
            film: filmOf({ scenes: [sceneOf("shot-1")] }),
          },
        ],
        [shot("shot-1")],
      );

      const missingReport = yield* auditOf(missingRevision.id, "f-prod");

      expect(statusOf(missingReport, "R6")).toBe("FAIL");
      expect(evidenceOf(missingReport, "R6").join(" ")).toContain("rev-missing");
    }),
);

it.effect("a missing saved film fails R6 and R7 instead of passing", () =>
  Effect.gen(function* () {
    const plan = boardPlan("Board", [shot("shot-1")]);

    const item = yield* setup({
      feedback: [
        fb("f-base", "2026-01-01T00:00:00.000Z", { creative: { kind: "board" } }),
        fb("f-prod", "2026-01-01T00:01:00.000Z", {
          creative: { kind: "produce", parent: "f-base", base: "board/0/result", plan },
        }),
      ],
      versions: [boardVersion("board/0/result", "f-base", plan)],
      saves: [],
    });

    const report = yield* auditOf(item.id, "f-prod");

    expect([statusOf(report, "R6"), statusOf(report, "R7")]).toEqual(["FAIL", "FAIL"]);
    expect(report.ok).toBe(false);
  }),
);

it.effect(
  "an unselected canvas note leaks by whitespace and case, and empty selections select nothing",
  () =>
    Effect.gen(function* () {
      const plan = boardPlan("Board", [shot("shot-1")]);

      const item = yield* setup({
        feedback: [
          fb("f-base", "2026-01-01T00:00:00.000Z", {
            creative: { kind: "board" },
            canvas: { selected: [], revision: 0 },
          }),
          fb("f-prod", "2026-01-01T00:01:00.000Z", {
            canvas: { selected: [], revision: 1 },
            creative: { kind: "produce", parent: "f-base", base: "board/0/result", plan },
          }),
        ],
        versions: [boardVersion("board/0/result", "f-base", plan)],
        canvas: {
          items: [{ id: "note-1", kind: "note", x: 0, y: 0, text: "Secret  NOTE\nIdea" }],
        },
        saves: [
          {
            feedbackId: "f-prod",
            revision: "rev-saved",
            film: filmOf({
              scenes: [
                sceneOf("shot-1", {
                  layers: [caption("cap-1", "contains SECRET note\nIDEA words")],
                }),
              ],
            }),
          },
        ],
      });

      const report = yield* auditOf(item.id, "f-prod");

      expect(statusOf(report, "R7")).toBe("FAIL");
      expect(evidenceOf(report, "R7").join(" ")).toContain("note-1");
    }),
);

it.effect("a changed line in a longer caption fails R6 as changed", () =>
  Effect.gen(function* () {
    const plan = boardPlan("Board", [shot("shot-1", "hello world")]);

    const item = yield* setup({
      feedback: [
        fb("f-base", "2026-01-01T00:00:00.000Z", { creative: { kind: "board" } }),
        fb("f-prod", "2026-01-01T00:01:00.000Z", {
          creative: { kind: "produce", parent: "f-base", base: "board/0/result", plan },
        }),
      ],
      versions: [boardVersion("board/0/result", "f-base", plan)],
      saves: [
        {
          feedbackId: "f-prod",
          revision: "rev-saved",
          film: filmOf({
            scenes: [sceneOf("shot-1", { layers: [caption("cap-1", "Say hello world!")] })],
          }),
        },
      ],
    });

    const report = yield* auditOf(item.id, "f-prod");

    expect(statusOf(report, "R6")).toBe("FAIL");
    expect(evidenceOf(report, "R6").join(" ")).toContain("line changed");
  }),
);

it.effect("R7 flags short explicit avoid phrases but skips short canvas notes", () =>
  Effect.gen(function* () {
    const plan = boardPlan("Board", [shot("shot-1")]);

    const item = yield* setup({
      feedback: [
        fb("f-base", "2026-01-01T00:00:00.000Z", { creative: { kind: "board" } }),
        fb("f-prod", "2026-01-01T00:01:00.000Z", {
          creative: { kind: "produce", parent: "f-base", base: "board/0/result", plan },
        }),
      ],
      versions: [boardVersion("board/0/result", "f-base", plan)],
      canvas: {
        items: [{ id: "note-1", kind: "note", x: 0, y: 0, text: "부채" }],
      },
      saves: [
        {
          feedbackId: "f-prod",
          revision: "rev-saved",
          film: filmOf({
            scenes: [sceneOf("shot-1", { layers: [caption("cap-1", "풍선과 부채")] })],
          }),
        },
      ],
    });

    const report = yield* auditOf(item.id, "f-prod", ["풍선"]);
    const evidence = evidenceOf(report, "R7").join("\n");

    expect(statusOf(report, "R7")).toBe("FAIL");
    expect(evidence).toContain('avoid phrase "풍선" matched');
    expect(evidence).toMatch(/not checked .*note "note-1"/);
  }),
);
