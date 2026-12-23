import { expect, spyOn, test } from "bun:test";

import { useSelector } from "@xstate/react";
import { Effect, Schema } from "effect";
import { act, createElement } from "react";
import { createActor } from "xstate";

import { requestEdit, resolveEdit } from "../src/core/edits.ts";
import { InvalidRequest } from "../src/core/errors.ts";
import { createItem } from "../src/core/items.ts";
import { replyPlans } from "../src/core/planningResult.ts";
import { readPlanning } from "../src/core/planningStore.ts";
import { planningInstructions, StoryboardEdit, StorySelection } from "../src/core/storyboard.ts";
import { storyMachine } from "../web/src/lib/story-machine.ts";
import { type FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";
import { controller, page, receiptFor, requests } from "./canvasWindowPlanning.ts";
import { plan } from "./cutFixtures.ts";
import { episode } from "./editorTabsSupport.ts";
import { testEffect } from "./effect.ts";
import { frame as styleFrame } from "./styleFrameFixtures.ts";
import { tempWorkspace } from "./support.ts";

installFakeWindow();

const concept = plan("door", "exit");

const target = { selected: [1, 2], variants: 3 } as const;

const edit = { ...target, plan: concept };

const single = { selected: [1], variants: 3 } as const;

const base = { sketch: "", visual: "Platform", purpose: "Opening", seconds: 2, line: "Go" };

const change = (line: string, number = 1, id = "door") => ({
  ...base,
  number,
  id,
  line,
});

const alternatives = (...lines: string[]) => ({
  alternatives: lines.map((line) => ({ changes: [change(line)] })),
});

test("variants accept 2 to 4 takes for one shot and cannot combine with style frames or figures", () => {
  const singleEdit = { ...single, plan: concept };

  for (const variants of [2, 3, 4]) {
    expect(Schema.is(StorySelection)({ selected: [1], variants })).toBeTrue();
    expect(Schema.is(StoryboardEdit)({ ...singleEdit, variants })).toBeTrue();
  }

  for (const fields of [
    { variants: 1 },
    { variants: 5 },
    { variants: 3, styleFrames: true },
    { variants: 3, figures: ["box"] },
  ]) {
    expect(Schema.is(StorySelection)({ ...single, ...fields })).toBeFalse();
    expect(Schema.is(StoryboardEdit)({ ...singleEdit, ...fields })).toBeFalse();
  }
});

test("a three-variation request asks for exactly three takes preserving selected shots and IDs", () => {
  const lines = planningInstructions("English", edit).join("\n");

  expect(lines).toContain("The user explicitly requested 3 distinct alternatives.");
  expect(lines).toContain('MUST return {"alternatives":[...]} with exactly 3 entries');

  const Example = Schema.fromJsonString(
    Schema.Struct({
      alternatives: Schema.Array(
        Schema.Struct({
          title: Schema.String,
          changes: Schema.Array(Schema.Struct({ number: Schema.Int, id: Schema.String })),
        }),
      ),
    }),
  );

  const example = Schema.decodeUnknownSync(Example)(planningInstructions("English", edit).at(-2));

  expect(example.alternatives.map((entry) => entry.title)).toEqual(["Take 1", "Take 2", "Take 3"]);

  for (const alternative of example.alternatives) {
    expect(alternative.changes).toEqual([
      { number: 1, id: "door" },
      { number: 2, id: "exit" },
    ]);
  }
});

test("a variants request accepts only as many alternatives as it asked for", () => {
  const request = { body: "Three takes", storyboard: { plan: concept, ...single } };

  for (const text of [
    JSON.stringify({ changes: [change("One")] }),
    JSON.stringify(alternatives("One", "Two")),
    JSON.stringify(alternatives("One", "Two", "Three", "Four")),
  ]) {
    expect(replyPlans(request, text)).toEqual([]);
  }

  const text = JSON.stringify(alternatives("One", "Two", "Three"));

  expect(
    replyPlans(request, text).map((value) =>
      value.kind === "board" ? value.plan.shots[0]?.line : undefined,
    ),
  ).toEqual(["One", "Two", "Three"]);
});

const it = testEffect(tempWorkspace("storyboard variants"));

it.effect("saving a variants result rejects a wrong count with an actionable message", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Return" });

    const { feedback: planRequest } = yield* requestEdit(item.id, {
      body: "Plan",
      creative: { kind: "board" },
    });

    const planned = yield* resolveEdit(item.id, planRequest.id, "Ready", undefined, {
      concepts: [concept],
    });

    const book = yield* readPlanning(planned);
    const version = book.versions[0]!;

    if (version.value.kind !== "board") throw new Error("Missing storyboard");

    const { feedback } = yield* requestEdit(item.id, {
      body: "Three takes",
      storyboard: { parent: planRequest.id, base: version.id, plan: version.value.plan, ...single },
    });

    for (const result of [
      { changes: [change("One")] },
      alternatives("One", "Two"),
      alternatives("One", "Two", "Three", "Four"),
    ]) {
      const failure = yield* Effect.flip(
        resolveEdit(item.id, feedback.id, "Takes", undefined, result),
      );

      expect(failure).toBeInstanceOf(InvalidRequest);
      expect(failure.message).toBe(
        "Return alternatives with exactly 3 distinct takes matching the selected shots.",
      );
    }

    const wrongShot = yield* Effect.flip(
      resolveEdit(item.id, feedback.id, "Wrong shot", undefined, {
        alternatives: ["One", "Two", "Three"].map((line) => ({
          changes: [change(line, 2, "exit")],
        })),
      }),
    );

    expect(wrongShot.message).toBe(
      "The result does not match this planning request. Only change the requested shots.",
    );
    expect((yield* readPlanning(item)).versions).toHaveLength(1);

    const saved = yield* readPlanning(
      yield* resolveEdit(item.id, feedback.id, "Takes", undefined, {
        alternatives: ["One", "Two", "Three"].map((line) => ({ changes: [change(line)] })),
      }),
    );

    expect(saved.versions.filter((entry) => entry.feedbackId === feedback.id)).toHaveLength(3);
  }),
);

it.effect("a variants request with canvas still requires a planning result", () =>
  Effect.gen(function* () {
    const item = yield* createItem({ title: "Return" });

    const { feedback: planRequest } = yield* requestEdit(item.id, {
      body: "Plan",
      creative: { kind: "board" },
    });

    const planned = yield* resolveEdit(item.id, planRequest.id, "Ready", undefined, {
      concepts: [concept],
    });

    const book = yield* readPlanning(planned);
    const version = book.versions[0]!;

    if (version.value.kind !== "board") throw new Error("Missing storyboard");

    const { feedback } = yield* requestEdit(item.id, {
      body: "Three takes",
      storyboard: { parent: planRequest.id, base: version.id, plan: version.value.plan, ...single },
      canvas: { selected: [] },
    });

    const failure = yield* Effect.flip(
      resolveEdit(item.id, feedback.id, "Takes", undefined, undefined, {
        ops: [{ op: "add", note: { x: 0, y: 0, text: "warmer" } }],
      }),
    );

    expect(failure).toBeInstanceOf(InvalidRequest);
    expect(failure.message).toBe(
      "Include the planning result in resolve_feedback.planning. Use ideas, outline, concepts, changes, or frames as requested.",
    );
    expect((yield* readPlanning(item)).versions).toHaveLength(1);
  }),
);

test("choosing variations never adds style frames, and a note clears the variations for good", async () => {
  const { figureSelection, selectionTarget } =
    await import("../web/src/components/editor/figures/figure-targets.ts");

  const painted = {
    ...concept,
    shots: [{ ...concept.shots[0]!, frame: styleFrame([]) }, concept.shots[1]!],
  };

  const bothPainted = {
    ...concept,
    shots: concept.shots.map((shot) => ({ ...shot, frame: styleFrame([]) })),
  };

  const canvas = { items: [{ id: "note", kind: "note" as const, x: 0, y: 0, text: "warmer" }] };

  expect(
    selectionTarget(bothPainted, { target: { selected: [1, 2], variants: 3 }, items: [] }, canvas),
  ).toEqual({ selected: [1, 2], variants: 3 });

  const chosen = selectionTarget(
    painted,
    { target: { selected: [1], variants: 3 }, items: [] },
    canvas,
  );

  expect(chosen).toEqual({ selected: [1], variants: 3 });

  const noted = figureSelection(painted, { target: chosen, items: [] }, ["note"], "toggle", {
    kind: "canvas",
  });

  const withNote = selectionTarget(painted, noted, canvas);

  expect(noted.target).toEqual({ selected: [1], variants: 3 });
  expect(withNote).toEqual({ selected: [1] });

  const unNoted = figureSelection(
    painted,
    { target: withNote, items: noted.items },
    ["note"],
    "toggle",
    { kind: "canvas" },
  );

  const restored = selectionTarget(painted, unNoted, canvas);

  expect(restored).toEqual({ selected: [1], styleFrames: true });
  expect(Schema.is(StorySelection)(restored)).toBeTrue();
});

test("retry preserves the variation count through selection and payload resolution", async () => {
  const { retryTarget, selectionPayload } =
    await import("../web/src/components/editor/planning-payload.ts");

  const retry = retryTarget({ ...single, plan: page.plan });
  expect(retry).toEqual(single);

  expect(selectionPayload(page, page.plan, { items: [] }, { target: retry, items: [] })).toEqual({
    kind: "ready",
    payload: {
      storyboard: expect.objectContaining({
        plan: page.plan,
        selected: [1],
        shotIds: ["door"],
        variants: 3,
      }),
    },
  });

  expect(
    selectionPayload(page, page.plan, page.book.canvas!, {
      target: { selected: [1], variants: 3 },
      items: ["main"],
    }),
  ).toEqual({ kind: "lost" });
});

test("empty variation prompts fall back to the localized variants body while typed prompts stay", async () => {
  const { EditorSession } = await import("../web/src/lib/editor-session.ts");
  const { en } = await import("../web/src/i18n/en.tsx");

  const { post, revise } = await requests(new EditorSession());
  post.mockImplementation(async () => receiptFor(post, crypto.randomUUID()));
  const actor = createActor(storyMachine).start();

  try {
    for (const text of ["", "  Change only the lighting  "]) {
      const sent = Promise.withResolvers<boolean>();
      actor.send({ type: "select", target: { selected: [1], variants: 3 }, text });
      actor.send({
        type: "submit",
        send: (body, selection) => {
          const result = revise(body, selection);
          sent.resolve(result);

          return result;
        },
      });

      expect(actor.getSnapshot().matches("submitting")).toBeTrue();
      expect(await sent.promise).toBeTrue();
      expect(post.mock.calls.at(-1)?.[1]).toMatchObject({
        body: text.trim() || en.story.variantsBody(3),
        storyboard: { variants: 3, selected: [1], shotIds: ["door"] },
      });
    }
  } finally {
    actor.stop();
    post.mockRestore();
  }
});

function elements(root: FakeElement): FakeElement[] {
  return root.children.flatMap((node) => [node, ...elements(node)]);
}

test("the selection bar toggles three variations in English and Korean only for one versioned row's cuts", async () => {
  const { SelectionBar } = await import("../web/src/components/editor/selection-bar.tsx");
  const { currentLocale, setLocale } = await import("../web/src/i18n/index.ts");
  const { en } = await import("../web/src/i18n/en.tsx");
  const { ko } = await import("../web/src/i18n/ko.tsx");
  const menus = await import("../web/src/components/editor/planning-version-menu.tsx");
  using menu = spyOn(menus, "CanvasMenuContent");
  menu.mockImplementation(({ children }) => createElement("section", { role: "menu" }, children));

  const actor = createActor(storyMachine).start();
  actor.send({ type: "select", target: { selected: [1], styleFrames: true } });

  function Bar() {
    const state = useSelector(actor, (snapshot) => snapshot);

    return createElement(SelectionBar, { state, dispatch: actor.send, blocked: false });
  }

  const item = { ...episode("variants-bar"), planning: page.book };
  const view = await controller(page, item, false, false, createElement(Bar));
  const host = main.document.body.children.at(-1)!;
  const previous = currentLocale();
  const actions = (label: string) => elements(host).filter((node) => node.textContent === label);

  const click = async (label: string) => {
    const button = elements(host).find(
      (node) => node.localName === "button" && node.textContent === label,
    );

    expect(button).toBeDefined();
    const event = new Event("click", { bubbles: true });
    Object.defineProperty(event, "target", { value: button });
    await act(async () => {
      host.dispatchEvent(event);
    });
  };

  try {
    expect(
      actions(en.canvasSelect.tryThree).some((node) => node.localName === "button"),
    ).toBeTrue();
    expect(
      actions(en.canvasSelect.tryThree).some((node) => node.getAttribute("role") === "menuitem"),
    ).toBeTrue();

    const initial = actions(en.canvasSelect.tryThree).find((node) => node.localName === "button");
    expect(initial?.getAttribute("aria-pressed")).toBe("false");

    await click(en.canvasSelect.tryThree);
    expect(actor.getSnapshot().context.selection).toEqual({ selected: [1], variants: 3 });

    const pressed = actions(en.canvasSelect.tryThree).find((node) => node.localName === "button");
    expect(pressed?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => setLocale("ko"));
    expect(
      actions(ko.canvasSelect.tryThree).some((node) => node.localName === "button"),
    ).toBeTrue();
    expect(
      actions(ko.canvasSelect.tryThree).some((node) => node.getAttribute("role") === "menuitem"),
    ).toBeTrue();
    await act(async () => setLocale(previous));

    await click(en.story.color);
    expect(actor.getSnapshot().context.selection).toEqual({ selected: [1], styleFrames: true });

    await click(en.canvasSelect.tryThree);
    expect(actor.getSnapshot().context.selection).toEqual({ selected: [1], variants: 3 });

    await click(en.canvasSelect.tryThree);
    expect(actor.getSnapshot().context.selection).toEqual({ selected: [1] });

    for (const id of ["note", "main"]) {
      await act(async () => actor.send({ type: "select", items: [id] }));
      expect(actions(en.canvasSelect.tryThree)).toHaveLength(0);
    }

    await act(async () =>
      actor.send({ type: "select", target: { selected: [1], figures: ["box"] } }),
    );
    expect(actions(en.canvasSelect.tryThree)).toHaveLength(0);

    await act(async () => {
      actor.send({
        type: "select",
        cuts: [
          { rowId: "main", versionId: page.key, number: 1 },
          { rowId: "other", versionId: page.key, number: 1 },
        ],
      });
    });
    expect(actions(en.canvasSelect.tryThree)).toHaveLength(0);

    await act(async () => {
      actor.send({ type: "select", target: { selected: [1] } });
      actor.send({ type: "play", ends: [1] });
      actor.send({ type: "select", target: { selected: [1] } });
    });
    expect(actor.getSnapshot().context.ends).toEqual([1]);
    expect(actions(en.canvasSelect.tryThree)).toHaveLength(0);
  } finally {
    if (currentLocale() !== previous) await act(async () => setLocale(previous));
    actor.stop();
    await view.unmount();
  }
});
