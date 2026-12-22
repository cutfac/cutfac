import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import type { BoardPage } from "../web/src/components/editor/creative-page.ts";
import type { PlanningRequestDeps } from "../web/src/components/editor/planning-request.ts";
import { en } from "../web/src/i18n/en.tsx";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { episode } from "./editorTabsSupport.ts";

const item = episode("planning request");

const plan = { title: "Door", why: "Open", shots: [shotOf("door", 1)] };

const cut = { selected: [1] as const, shotIds: ["door"] };

const receipt = { item, sent: "claude", feedbackId: "new", warnings: [] } as const;

const page: BoardPage = {
  kind: "board",
  key: "original",
  feedback: { id: "source", at: "1", author: "user", status: "resolved", body: "Plan" },
  book: { version: 1, created: "1", versions: [], drafts: [] },
  parent: undefined,
  saved: undefined,
  version: undefined,
  approval: false,
  question: false,
  pending: false,
  queued: false,
  base: plan,
  plan,
  edit: undefined,
  updated: false,
  compare: undefined,
  creative: { kind: "board" },
};

const { window, location, document } = globalThis;

const { languages } = navigator;

beforeAll(async () => {
  await import("sonner");
  Object.assign(globalThis, {
    window: { HTMLIFrameElement: EventTarget, addEventListener() {} },
    location: { search: "?api=http://cutfac.test" },
    document: { documentElement: {} },
  });
  Object.assign(navigator, { languages: ["en"] });
});

afterAll(() => {
  Object.assign(globalThis, { window, location, document });
  Object.assign(navigator, { languages });
});

async function requests(overrides: Partial<PlanningRequestDeps>) {
  const { planningRequests } = await import("../web/src/components/editor/planning-request.ts");
  const { api } = await import("../web/src/api.ts");
  const session = new EditorSession();
  session.rememberItem(item);

  const { revise, chat } = planningRequests({
    page,
    item,
    settledOps: async () => true,
    session,
    story: en.story,
    agent: "claude",
    settings: {},
    attachments: [],
    disabled: false,
    writer: { flush: async () => undefined },
    onRun: session.setRun,
    ...overrides,
  });

  return { post: spyOn(api, "requestEdit").mockResolvedValue(receipt), revise, chat, session };
}

async function saveBoard(value: BoardPage["plan"]) {
  const { itemStore } = await import("../web/src/lib/item-store.ts");
  const store = itemStore(item.id, item);
  await store.acceptPlanning(store.ticket(), {
    planning: {
      ...page.book,
      drafts: [{ base: page.key, token: "saved", value: { kind: "board", plan: value } }],
    },
    revision: "saved",
  });

  return "saved";
}

test("a cut request sent right after drawing carries the figure the flush saved", async () => {
  const figure = { id: "f1", kind: "rect", x: 0.1, y: 0.1, w: 0.3, h: 0.3 } as const;
  const drawn = { ...plan, shots: [{ ...shotOf("door", 1), figures: [figure] }] };

  const { post, revise } = await requests({
    writer: {
      flush: async () => {
        await Promise.resolve();

        return saveBoard(drawn);
      },
    },
  });

  try {
    await revise("Make it red", {
      ...cut,
      region: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 },
      figures: ["f1"],
    });
    const storyboard = post.mock.calls[0]?.[1].storyboard;
    expect([storyboard?.figures, storyboard?.plan.shots[0]?.figures]).toEqual([["f1"], [figure]]);
  } finally {
    post.mockRestore();
  }
});

test("a request stops and keeps its draft when a canvas write it waited for was refused", async () => {
  const { selectionDraftKey } = await import("../web/src/lib/story-machine.ts");
  const { post, revise, session } = await requests({ settledOps: async () => false });
  const key = selectionDraftKey(cut, []);

  session.rememberPromptDrafts(page.key, new Map([[key, "Make it red"]]));

  try {
    expect(await revise("Make it red", cut)).toBeFalse();
    expect(post).not.toHaveBeenCalled();
    expect(session.get("storyPromptDrafts").get(page.key)?.get(key)).toBe("Make it red");
    expect(session.get("sending")).toBeFalse();
  } finally {
    post.mockRestore();
  }
});

test("a board chat carries the plan as it is once the canvas writes before it landed", async () => {
  const typed = { ...plan, title: "Door, opened" };
  let pending: BoardPage["plan"] | undefined;

  const { post, chat } = await requests({
    settledOps: async () => {
      pending = typed;

      return true;
    },
    writer: { flush: async () => pending && saveBoard(pending) },
  });

  try {
    await chat("What comes next?");
    expect(post.mock.calls[0]?.[1]).toMatchObject({
      creative: { kind: "board", plan: typed },
      canvas: { selected: [] },
    });
  } finally {
    post.mockRestore();
  }
});

test("a board chat stops when a canvas write it waited for was refused", async () => {
  const { post, chat } = await requests({ settledOps: async () => false });

  try {
    expect(await chat("What comes next?")).toBeFalse();
    expect(post).not.toHaveBeenCalled();
  } finally {
    post.mockRestore();
  }
});
