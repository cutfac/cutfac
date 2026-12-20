import { expect } from "bun:test";

import { Effect, Layer, Schema } from "effect";

import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { InvalidRequest } from "../src/core/errors.ts";
import { fileKey } from "../src/core/fileName.ts";
import { readHistory } from "../src/core/historyStore.ts";
import { createItem, getItem, resolveFeedback } from "../src/core/items.ts";
import { Planning } from "../src/core/planning.ts";
import { ProductionCopy } from "../src/core/planningProduction.ts";
import { changePlanning, readPlanning } from "../src/core/planningStore.ts";
import { Workspace } from "../src/core/workspace.ts";
import { newestPlanning } from "../web/src/lib/creative.ts";
import { testEffect } from "./effect.ts";
import { mcpServer } from "./mcpClient.ts";
import { boardServer, decodedOf } from "./routeSupport.ts";
import { fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("planning"), fakeAgents));

const receipt = Schema.Struct({ feedbackId: Schema.String });

const frame = { sketch: "", visual: "Platform", purpose: "Opening", seconds: 2, line: "Go" };

const concept = {
  title: "Return",
  why: "Waiting",
  shots: [frame, { ...frame, visual: "Steps", line: "Stay" }],
};

it.live(
  "an agent outside the board can return a storyboard to the workspace and a second client can reopen it",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { sendJson, send } = yield* boardServer();
      const item = yield* createItem({ title: "Journey" });

      const result = yield* decodedOf(
        receipt,
        yield* sendJson("POST", "/api/item/edit?id=" + item.id, {
          agent: "queue",
          body: "Plan the return",
          creative: { kind: "board" },
        }),
      );

      const server = yield* mcpServer(ws.root);

      const args = {
        item: item.id,
        feedbackId: result.feedbackId,
        resolution: "Two shots",
        planning: { concepts: [concept] },
      };

      yield* server.call("resolve_feedback", args, Schema.Struct({ ok: Schema.Boolean }));
      expect(yield* ws.exists(item.dir + "/planning.json")).toBe(true);
      const response = yield* send("/api/item?id=" + item.id);

      const { planning } = yield* decodedOf(Schema.Struct({ planning: Planning }), response);

      const version = planning.versions[0]!;

      if (version.value.kind !== "board") throw new Error("Missing storyboard");
      expect(version.value.plan.shots.map((s) => s.line)).toEqual(["Go", "Stay"]);
      expect(new Set(version.value.plan.shots.map((s) => s.id)).size).toBe(2);
      expect((yield* getItem(item.id)).doc.feedback[0]?.status).toBe("resolved");
      yield* server.call("resolve_feedback", args, Schema.Struct({ ok: Schema.Boolean }));

      const summary = yield* server.call(
        "get_item",
        { id: item.id },
        Schema.Struct({ planning: Planning }),
      );

      expect(summary.planning.versions.map((v) => v.id)).toEqual([version.id]);
    }),
);

const openBoard = Effect.fnUntraced(function* () {
  const item = yield* createItem({ title: "Return" });
  const { feedback } = yield* requestEdit(item.id, { body: "Plan", creative: { kind: "board" } });

  const resolved = yield* resolveEdit(item.id, feedback.id, "Ready", undefined, {
    concepts: [concept],
  });

  const book = yield* readPlanning(resolved);
  const version = book.versions[0]!;

  if (version.value.kind !== "board") throw new Error("Missing storyboard");

  return { item, parent: feedback.id, base: version.id, plan: version.value.plan };
});

it.effect(
  "cut figures survive a checkpoint, a row fork and choosing the saved version over its draft for production",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      const figures = [{ id: "label", kind: "text", x: 0.1, y: 0.8, text: "Here" }] as const;
      const shots = plan.shots.with(0, { ...plan.shots[0]!, figures });

      const draft = yield* changePlanning(item.id, {
        kind: "draft",
        base,
        expected: null,
        value: { kind: "board", plan: { ...plan, shots } },
      });

      const saved = yield* changePlanning(item.id, {
        kind: "checkpoint",
        base,
        expected: draft.drafts[0]!.token,
      });

      const fork = yield* changePlanning(item.id, {
        kind: "fork",
        base: saved.current!,
        value: saved.versions.at(-1)!.value,
        row: { id: "copy", x: 0, y: 440 },
      });

      const copy = fork.versions.at(-1)!;

      yield* changePlanning(item.id, {
        kind: "draft",
        base: copy.id,
        expected: null,
        value: { kind: "board", plan },
      });
      yield* changePlanning(item.id, { kind: "select", base: copy.id, expected: saved.current! });
      const book = yield* readPlanning(item);
      const chosen = book.versions.find((v) => v.id === book.current);

      if (chosen?.value.kind !== "board") throw new Error("Missing selected version");
      expect(chosen.value.plan.shots[0]?.figures).toEqual(figures);

      const { feedback } = yield* requestEdit(item.id, {
        body: "Produce the copy",
        creative: { kind: "produce", base: chosen.id, parent, plan: chosen.value.plan },
      });

      const ws = yield* Workspace;

      const frozen = yield* Schema.decodeEffect(Schema.fromJsonString(ProductionCopy))(
        yield* ws.readText(`${item.dir}/history/planning/${fileKey(feedback.id)}.json`),
      );

      expect(frozen.creative.plan?.shots[0]?.figures).toEqual(figures);
    }),
);

it.effect(
  "a late revision keeps the newer choice and never applies a change to the wrong shot",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      const { id } = item;

      const { feedback } = yield* requestEdit(id, {
        body: "Change the opening",
        storyboard: { parent, base, plan, selected: [1] },
      });

      const draft = yield* changePlanning(id, {
        base,
        kind: "draft",
        expected: null,
        value: { kind: "board", plan: { ...plan, title: "Second choice" } },
      });

      const current = yield* changePlanning(id, {
        kind: "checkpoint",
        base,
        expected: draft.drafts[0]!.token,
      });

      const resolve = (shotId: string) =>
        resolveEdit(id, feedback.id, "New first line", undefined, {
          changes: [{ ...frame, number: 1, id: shotId, line: "Wait" }],
        });

      expect((yield* Effect.flip(resolve(plan.shots[1]!.id!)))._tag).toBe("InvalidRequest");
      const updated = yield* readPlanning(yield* resolve(plan.shots[0]!.id!));
      expect(updated.current).toBe(current.current);
      expect(newestPlanning(updated, current).versions.at(-1)?.feedbackId).toBe(feedback.id);
      const proposal = updated.versions.at(-1)!;
      expect(proposal.parent).toBe(base);
      expect(proposal.value).toMatchObject({
        plan: { title: "Return", shots: [{ id: plan.shots[0]!.id, line: "Wait" }, plan.shots[1]] },
      });
    }),
);

it.effect(
  "saving an incomplete draft cannot erase a competing edit or start production until the draft is complete",
  () =>
    Effect.gen(function* () {
      const { item, parent, base, plan } = yield* openBoard();
      const { id } = item;

      const draft = (title: string, expected: string | null) =>
        changePlanning(id, {
          kind: "draft",
          base,
          expected,
          value: { kind: "board", plan: { ...plan, title } },
        });

      const empty = yield* draft("", null);
      expect((yield* Effect.flip(draft("Stale", null)))._tag).toBe("Conflict");

      const produce = (title: string) =>
        requestEdit(id, {
          body: "Make this",
          creative: { kind: "produce", parent, base, plan: { ...plan, title } },
        });

      expect((yield* Effect.flip(produce("Return")))._tag).toBe("InvalidRequest");
      yield* draft("Final", empty.drafts[0]!.token);
      expect((yield* Effect.flip(produce("Return")))._tag).toBe("Conflict");
      const { feedback } = yield* produce("Final");
      const sealed = yield* readPlanning(yield* getItem(id));
      const ws = yield* Workspace;

      const archive = Schema.fromJsonString(
        Schema.Struct({
          body: Schema.String,
          creative: Schema.Struct({
            base: Schema.String,
            plan: Schema.Struct({ title: Schema.String }),
          }),
        }),
      );

      const frozen = yield* Schema.decodeEffect(archive)(
        yield* ws.readText(item.dir + "/history/planning/" + fileKey(feedback.id) + ".json"),
      );

      expect(frozen).toMatchObject({
        body: "Make this",
        creative: { base: sealed.current, plan: { title: "Final" } },
      });
      expect(sealed.drafts).toHaveLength(0);
      expect(feedback.creative?.base).toBe(sealed.current);
      expect(sealed.current).not.toBe(base);
      yield* draft("Later", null);
      const reopened = yield* getItem(id);
      expect(reopened.doc.feedback).toHaveLength(2);
      expect(reopened.doc.feedback.at(-1)?.creative?.plan?.title).toBe("Final");
    }),
);

it.effect("a stale selection cannot silently send a different idea to production", () =>
  Effect.gen(function* () {
    const { id } = yield* createItem({ title: "Garden" });
    const { feedback } = yield* requestEdit(id, { body: "Suggest", creative: { kind: "ideas" } });

    const first = {
      title: "Spring",
      premise: "New growth",
      hook: "Bud",
      why: "Bright",
      seconds: 4,
    };

    const other = { ...first, title: "Summer" };

    const ready = yield* resolveEdit(id, feedback.id, "Ideas", undefined, {
      ideas: [first, other],
    });

    const base = (yield* readPlanning(ready)).current!;
    yield* changePlanning(id, {
      kind: "draft",
      base,
      expected: null,
      value: { kind: "ideas", selected: [1] },
    });

    const rejected = yield* Effect.flip(
      requestEdit(id, {
        body: "Make it",
        creative: { kind: "produce", base, parent: feedback.id, ideas: [first] },
      }),
    );

    expect(rejected._tag).toBe("Conflict");
    expect((yield* getItem(id)).doc.feedback).toHaveLength(1);
  }),
);

it.effect("a request closed without a plan refuses a late planning result", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Garden" });

    const { feedback } = yield* requestEdit(item.id, {
      body: "Suggest",
      creative: { kind: "ideas" },
    });

    yield* resolveFeedback(item.id, feedback.id, "Not needed");

    const idea = { title: "Spring", premise: "New growth", hook: "Bud", why: "Bright", seconds: 4 };

    const refused = yield* Effect.flip(
      resolveEdit(item.id, feedback.id, "Ideas", undefined, { ideas: [idea] }),
    );

    expect(refused).toBeInstanceOf(InvalidRequest);
    expect(refused.message).toBe(
      "This request is already resolved. Ask for more in a new request.",
    );
    expect((yield* readPlanning(item)).versions).toHaveLength(0);
  }),
);

const resolveIdea = Effect.fnUntraced(function* (basis: string) {
  const { id } = yield* createItem({ title: "Garden" });
  const { feedback } = yield* requestEdit(id, { body: "Suggest", creative: { kind: "ideas" } });

  const idea = {
    title: "Spring",
    premise: "New growth",
    hook: "Bud",
    why: "A first-time viewer would stay to see it open",
    basis,
    seconds: 4,
  };

  return yield* resolveEdit(id, feedback.id, JSON.stringify({ ideas: [idea] }));
});

it.effect(
  "an idea's basis survives the planning result decode and the planning.json round-trip",
  () =>
    Effect.gen(function* () {
      const basis = "learned/garden/learned.yaml: the first buds open in March";
      const resolved = yield* resolveIdea(basis);
      const [version] = (yield* readPlanning(resolved)).versions;

      if (version?.value.kind !== "ideas") throw new Error("Missing ideas");
      expect(version.value.ideas[0]?.basis).toBe(basis);
    }),
);

it.effect("an empty basis does not prevent an idea from resolving", () =>
  Effect.gen(function* () {
    const resolved = yield* resolveIdea("");
    expect(resolved.doc.feedback[0]?.status).toBe("resolved");
  }),
);

it.live(
  "a damaged plan leaves the video editor accessible without overwriting the workspace file",
  () =>
    Effect.gen(function* () {
      const { send, sendJson } = yield* boardServer();
      const ws = yield* Workspace;
      const { item, base } = yield* openBoard();
      const file = item.dir + "/planning.json";
      yield* ws.writeText(file, "{");
      const detail = yield* send("/api/item?id=" + item.id);
      expect(detail.status).toBe(200);

      const { planningError } = yield* decodedOf(
        Schema.Struct({ planningError: Schema.String }),
        detail,
      );

      expect(planningError).toContain("planning.json");

      const update = yield* sendJson("POST", "/api/item/planning?id=" + item.id, {
        kind: "discard",
        base,
        expected: null,
      });

      expect(update.status).toBeGreaterThanOrEqual(400);
      expect(yield* ws.readText(file)).toBe("{");
    }),
);

it.effect(
  "choosing the original in a comparison leaves its working draft available for later",
  () =>
    Effect.gen(function* () {
      const { item, base, plan } = yield* openBoard();
      yield* changePlanning(item.id, {
        kind: "draft",
        base,
        expected: null,
        value: { kind: "board", plan: { ...plan, title: "Unfinished" } },
      });
      const picked = yield* changePlanning(item.id, { kind: "select", base, expected: base });
      expect(picked.versions.find((v) => v.id === picked.current)?.value).toMatchObject({
        plan: { title: "Return" },
      });
      expect(picked.drafts.some((d) => d.base === picked.current)).toBe(false);
      expect(picked.drafts.find((d) => d.base === base)?.value).toMatchObject({
        plan: { title: "Unfinished" },
      });
    }),
);

it.live(
  "the first editable film keeps the approved shot IDs and production request even with a newer open brief",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, parent, base, plan } = yield* openBoard();

      const { feedback } = yield* requestEdit(item.id, {
        body: "Use this storyboard",
        creative: { kind: "produce", base, parent, plan },
      });

      yield* requestEdit(item.id, { body: "Try another idea", creative: { kind: "ideas" } });
      yield* requestEdit(item.id, { body: "Another video request" });
      const server = yield* mcpServer(ws.root);

      const film = {
        version: 1,
        output: "[9x16] Return.mp4",
        width: 180,
        height: 320,
        fps: { num: 24, den: 1 },
        scenes: plan.shots.map((shot) => ({
          id: shot.id!,
          frames: shot.seconds * 24,
          background: "#151622",
          layers: [],
        })),
      };

      const saved = Schema.Struct({ composition: Schema.Struct({ revision: Schema.String }) });

      const result = yield* server.call(
        "compose",
        { id: item.id, film, feedbackId: feedback.id },
        saved,
      );

      const history = yield* readHistory(item);
      const version = history.versions.find((v) => v.revision === result.composition.revision);
      expect(version?.feedbackId).toBe(feedback.id);
      yield* resolveEdit(item.id, feedback.id, "First draft");

      const stale = yield* Effect.flip(
        server.call(
          "compose",
          {
            id: item.id,
            film: { ...film, scenes: film.scenes.slice(1) },
            revision: result.composition.revision,
            feedbackId: feedback.id,
          },
          saved,
        ),
      );

      expect(stale.message).toContain("request");
      expect((yield* readHistory(item)).versions).toHaveLength(1);
    }),
);

it.effect(
  "a blocked history copy warns without dropping the already recorded production request",
  () =>
    Effect.gen(function* () {
      const ws = yield* Workspace;
      const { item, base, plan, parent } = yield* openBoard();
      const block = item.dir + "/history/planning";
      yield* ws.writeText(block, "keep this file");

      const result = yield* requestEdit(item.id, {
        body: "Use quiet music",
        creative: { kind: "produce", base, parent, plan },
      });

      expect(result.warnings.join(" ")).toContain("history");
      expect(yield* ws.readText(block)).toBe("keep this file");
      const feedback = (yield* getItem(item.id)).doc.feedback;
      expect(
        feedback.filter((f) => f.creative?.kind === "produce").map((f) => f.creative?.base),
      ).toEqual([base]);
    }),
);
