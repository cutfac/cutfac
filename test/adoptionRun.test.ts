import { expect } from "bun:test";
import { join } from "node:path";

import { Effect, FileSystem, Layer, Option } from "effect";

import { editRuns, runEdit } from "../src/core/agentRun.ts";
import { refuse } from "../src/core/approval.ts";
import { saveFilm } from "../src/core/compositionStore.ts";
import { acceptEdit } from "../src/core/editAccept.ts";
import { EditMaterial } from "../src/core/editMaterial.ts";
import { waitingLine } from "../src/core/editWaiting.ts";
import { addFeedback, createItem, findFeedback, getItem } from "../src/core/items.ts";
import { filmOf, scene, shotOf } from "./adoptionFixtures.ts";
import { testEffect } from "./effect.ts";
import { FakeAgentDir, fakeAgents, tempWorkspace } from "./support.ts";

const it = testEffect(Layer.merge(tempWorkspace("adoption-run"), fakeAgents));

const material = EditMaterial.of({
  prepare: () => Effect.void,
  ready: () => Effect.succeed([]),
  resume: Effect.void,
});

const staleAdoption = Effect.gen(function* () {
  const item = yield* createItem({ title: "Queued adoption" });
  const base = filmOf([scene("s1", 30), scene("s2", 30)]);
  const revision = yield* saveFilm(item, base, undefined);

  const plan = {
    title: "Cuts",
    why: "Change",
    shots: [shotOf("s1", 1), shotOf("s2", 1)],
  };

  const accepted = yield* acceptEdit(
    item.id,
    {
      body: "Apply cut",
      creative: { kind: "produce", plan, adopt: { shots: ["s1"], revision } },
    },
    { agent: "claude" },
  );

  yield* saveFilm(
    item,
    {
      ...base,
      scenes: [base.scenes[0]!, { ...base.scenes[1]!, background: "#333333" }],
    },
    revision,
    { cause: "edit" },
  );

  return { item, accepted };
});

it.live("a stale queued adoption fails before it runs and the waiting line continues", () =>
  Effect.gen(function* () {
    const { item, accepted } = yield* staleAdoption;
    const next = yield* addFeedback(item.id, { body: "Later" }, { agent: "claude" });
    const spec = editRuns<never>(() => Effect.void);

    const picked = yield* (
      spec.next?.({
        itemId: item.id,
        feedbackId: accepted.feedback.id,
        agent: "claude",
      }) ?? Effect.succeedNone
    );

    expect(Option.getOrUndefined(picked)?.feedbackId).toBe(next.feedback.id);
    const saved = yield* getItem(item.id);
    const failed = saved.doc.feedback.find((entry) => entry.id === accepted.feedback.id);

    expect(failed?.waiting).toBeUndefined();
    expect(failed?.run).toMatchObject({
      status: "failed",
      error: "The video changed since you checked. Check the cuts again.",
    });
    expect(waitingLine(saved.doc).map((entry) => entry.id)).toEqual([next.feedback.id]);
  }),
);

it.live("a stale adoption started directly fails before the agent spawns", () =>
  Effect.gen(function* () {
    const fakes = yield* FakeAgentDir;
    const fs = yield* FileSystem.FileSystem;
    const marker = join(fakes.dir, "spawned");

    yield* fakes.bin(
      "claude",
      `echo ran >> "${marker}"
echo '{"type":"result","subtype":"success","session_id":"s1","result":"Done."}'
`,
    );
    const { item, accepted } = yield* staleAdoption;
    const errors: string[] = [];

    yield* runEdit(undefined)(
      { itemId: item.id, feedbackId: accepted.feedback.id, agent: "claude" },
      (event) =>
        Effect.sync(() => {
          if (event.type === "error") errors.push(event.error);
        }),
      refuse,
    ).pipe(Effect.provideService(EditMaterial, material));

    const saved = yield* findFeedback(yield* getItem(item.id), accepted.feedback.id);

    expect(saved.run).toMatchObject({
      status: "failed",
      error: "The video changed since you checked. Check the cuts again.",
    });
    expect(errors).toEqual(["The video changed since you checked. Check the cuts again."]);
    expect(yield* fs.exists(marker)).toBe(false);
  }),
);
