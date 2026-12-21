import { afterAll, expect, spyOn, test } from "bun:test";

import { Option } from "effect";

import type { EditReceipt, ItemPointer } from "../web/src/api.ts";
import type { BoardPage, CreativePage } from "../web/src/components/editor/creative-page.ts";
import { en } from "../web/src/i18n/en.tsx";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { episode } from "./editorTabsSupport.ts";

const globals = ["window", "location", "document"].map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);

const languages = Object.getOwnPropertyDescriptor(navigator, "languages");

await import("sonner");

Object.assign(globalThis, {
  window: { addEventListener() {} },
  location: { search: "?api=http://cutfac.test" },
  document: { documentElement: {} },
});

Object.assign(navigator, { languages: ["en"] });

const { api } = await import("../web/src/api.ts");

const { planningRequests } = await import("../web/src/components/editor/planning-request.ts");

afterAll(() => {
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }

  if (languages) Object.defineProperty(navigator, "languages", languages);
  else Reflect.deleteProperty(navigator, "languages");
});

const item = episode("video");

const plan = { title: "Door", why: "Open", shots: [shotOf("door", 1)] };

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

const teaser: ItemPointer = { kind: "item", item: { id: "teaser", created: "2026-11-01" } };

const recap: ItemPointer = { kind: "item", item: { id: "recap" } };

const receipt: EditReceipt = { item, sent: "claude", feedbackId: "new", warnings: [] };

function planning(session: EditorSession, board: CreativePage = page) {
  return planningRequests({
    page: board,
    item,
    acknowledgedCanvas: () => ({ items: [{ kind: "note", id: "note", text: "Red", x: 0, y: 0 }] }),
    latestPlan: () => Option.none(),
    session,
    story: en.story,
    agent: "claude",
    settings: {},
    attachments: [],
    disabled: false,
    writer: { flush: async () => {} },
    settledOps: async () => true,
    lost: "lost",
    onItem: () => {},
    onRun: session.setRun,
  });
}

function attached(pointer: ItemPointer, token: string) {
  const session = new EditorSession();

  session.rememberItem(item);
  session.set("pointers", [{ token, pointer }]);

  return session;
}

const door = { selected: [1] as const, shotIds: ["door"] };

const sends: ReadonlyArray<
  readonly [string, (requests: ReturnType<typeof planning>) => Promise<boolean>]
> = [
  ["chat", (requests) => requests.chat("Make the opening punchier")],
  ["selected shots", (requests) => requests.revise("Warmer light", door)],
  ["style frames", (requests) => requests.revise("", { ...door, styleFrames: true })],
  [
    "canvas selection",
    (requests) => requests.ask("Use this note", { target: undefined, items: ["note"] }),
  ],
  ["production", (requests) => requests.submit("Make it", { creative: { kind: "produce", plan } })],
];

for (const [kind, send] of sends) {
  test(`a planning ${kind} request takes the attached videos and clears them once accepted`, async () => {
    const session = attached(teaser, "attached");
    using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);

    expect(await send(planning(session))).toBeTrue();
    expect(post.mock.calls[0]?.[1]).toMatchObject({ delivery: "queue", pointers: [teaser] });
    expect(session.get("pointers")).toEqual([]);
  });
}

test("a failed planning request keeps the attached videos; a later one clears only what it took", async () => {
  const session = attached(teaser, "attached");
  const later = { token: "later", pointer: recap };
  const pending = Promise.withResolvers<EditReceipt>();
  using post = spyOn(api, "requestEdit").mockRejectedValueOnce(new Error("Offline"));

  await expect(planning(session).chat("Make the opening punchier")).rejects.toThrow("Offline");
  expect(session.get("pointers")).toEqual([{ token: "attached", pointer: teaser }]);

  post.mockImplementationOnce(() => pending.promise);
  const sending = planning(session).chat("Make the opening punchier");

  await Promise.resolve();
  session.set("pointers", (current) => [...current, later]);
  pending.resolve(receipt);

  expect(await sending).toBeTrue();
  expect(post.mock.calls.map(([, input]) => input.pointers)).toEqual([[teaser], [teaser]]);
  expect(session.get("pointers")).toEqual([later]);
});

const waiting: Extract<CreativePage, { kind: "waiting" }> = {
  kind: "waiting",
  key: "waiting",
  feedback: { ...page.feedback, status: "open", body: "Plan the door", pointers: [recap] },
  book: page.book,
  parent: undefined,
  saved: undefined,
  version: undefined,
  approval: false,
  question: false,
  pending: false,
  queued: false,
  creative: { kind: "board" },
};

const resends = [
  ["a retry of a waiting request", waiting, waiting.feedback.body, [recap]],
  ["new words for a waiting request", waiting, "Shorter, please", [teaser]],
  ["the same words on a board", { ...page, feedback: waiting.feedback }, "Plan the door", [teaser]],
] as const;

test("only a retry of a waiting planning request goes with its own videos instead of the ones attached since", async () => {
  using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);

  const left = [];

  for (const [, board, body] of resends) {
    const session = attached(teaser, "since");

    await planning(session, board).submit(body, { creative: board.creative });
    left.push(session.get("pointers"));
  }

  expect(post.mock.calls.map(([, input]) => input.pointers)).toEqual(
    resends.map(([, , , sent]) => sent),
  );
  expect(left).toEqual([[{ token: "since", pointer: teaser }], [], []]);
});
