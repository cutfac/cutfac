import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";

import { Option } from "effect";
import { act } from "react";

import type { PlanVersion } from "../src/core/planning.ts";
import type { EditReceipt, ItemPointer } from "../web/src/api.ts";
import type { BoardPage, CreativePage } from "../web/src/components/editor/creative-page.ts";
import { en } from "../web/src/i18n/en.tsx";
import { EditorSession } from "../web/src/lib/editor-session.ts";
import { removeDraftPointer } from "../web/src/lib/pointer-draft.ts";
import { shotOf } from "./adoptionFixtures.ts";
import { mountBoard, stubBrowser } from "./canvasReloadSupport.ts";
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

const frameUploads = await import("../web/src/api/pointer-frames.ts");

const { frameUrl, holdFrame, releaseFrame } = await import("../web/src/lib/pointer-frames.ts");

const { resetItemStores } = await import("../web/src/lib/item-store.ts");

// Every test here shares one item id, and a row placed by one must not be the board the next shows.
beforeEach(resetItemStores);

afterAll(() => {
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }

  if (languages) Object.defineProperty(navigator, "languages", languages);
  else Reflect.deleteProperty(navigator, "languages");
});

const item = {
  ...episode("pointer planning"),
  planning: {
    version: 1 as const,
    created: "1",
    versions: [],
    drafts: [],
    canvas: { items: [{ kind: "note" as const, id: "note", text: "Red", x: 0, y: 0 }] },
  },
};

const plan = { title: "Door", why: "Open", shots: [shotOf("door", 1)] };

const page: BoardPage = {
  kind: "board",
  key: "original",
  feedback: { id: "source", at: "1", author: "user", status: "resolved", body: "Plan" },
  book: item.planning,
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

const staged = "f".repeat(32);

/** A part of the teaser whose frame is held, as a drag leaves it. */
function heldPart(key: string): ItemPointer {
  holdFrame(key, Promise.resolve(Option.some(new Blob(["jpeg"]))));

  return { ...teaser, part: { key, revision: "saved", timecode: 3, end: 5 } };
}

const withFrame = (pointer: ItemPointer): ItemPointer => ({
  ...pointer,
  part: { ...pointer.part!, frame: staged },
});

/** What taking a chip off does. */
function takeOff(session: EditorSession, pointer: ItemPointer) {
  session.set("pointers", (current) => removeDraftPointer(current, pointer.part!.key));
  releaseFrame(pointer.part!.key);
}

const receipt: EditReceipt = { item, sent: "claude", feedbackId: "new", warnings: [] };

function planning(
  session: EditorSession,
  board: CreativePage = page,
  writer = { flush: async () => undefined },
) {
  return planningRequests({
    page: board,
    item,
    session,
    story: en.story,
    agent: "claude",
    settings: {},
    attachments: [],
    disabled: false,
    writer,
    settledOps: async () => true,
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

for (const action of ["make", "adopt"] as const) {
  test(`${action} sends what was attached at the click, frames too, whatever changes during row placement`, async () => {
    const part = heldPart(`${action}-part`);
    const session = attached(part, "attached");
    const later = { token: "later", pointer: recap };

    const version: PlanVersion = {
      id: page.key,
      feedbackId: page.feedback.id,
      index: 0,
      at: "1",
      value: { kind: "board", plan },
    };

    const book = { ...page.book, versions: [version], canvas: { items: [] } };

    const placing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    using change = spyOn(api, "changePlanning");

    change.mockImplementation(async (_, input) => {
      if (input.kind !== "canvas" || input.ops[0].op !== "add") throw new Error("Expected a row");
      placing.resolve();
      await release.promise;

      return {
        planning: { ...book, revision: 1, canvas: { items: [input.ops[0].item] } },
        revision: "placed",
      };
    });

    using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);
    using upload = spyOn(frameUploads, "uploadPointerFrame").mockResolvedValue(staged);
    const restore = await stubBrowser();

    try {
      const { planning: controller } = await mountBoard(item.id, {
        page: { ...page, version, book },
        session,
      });

      await act(async () => {
        const making =
          action === "make" ? controller.make() : controller.adopt(["door"], "revision");

        await placing.promise;
        takeOff(session, part);
        session.set("pointers", (current) => [...current, later]);
        release.resolve();
        expect(await making).toBeTrue();
      });
      expect(post.mock.calls[0]?.[1].pointers).toEqual([withFrame(part)]);
      expect(upload).toHaveBeenCalledTimes(1);
      expect(session.get("pointers")).toEqual([later]);
    } finally {
      restore();
    }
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

test("a part taken off while a planning request waits for the board to save still goes with its frame", async () => {
  const part = heldPart("flushed");
  const session = attached(part, "attached");
  const saving = Promise.withResolvers<undefined>();
  using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);
  using upload = spyOn(frameUploads, "uploadPointerFrame").mockResolvedValue(staged);

  const sending = planning(session, page, { flush: () => saving.promise }).chat("Like this part");
  takeOff(session, part);
  saving.resolve(undefined);

  expect(await sending).toBeTrue();
  expect([post.mock.calls[0]?.[1].pointers, upload.mock.calls.length]).toEqual([
    [withFrame(part)],
    1,
  ]);
});

test("a planning request whose session listener throws lets go of its frames and of sending", async () => {
  const part = heldPart("listener");
  const session = attached(part, "attached");
  using post = spyOn(api, "requestEdit").mockResolvedValue(receipt);

  // The frame shows once the canvas painted it.
  await new Promise((resolve) => setImmediate(resolve));

  const stop = session.subscribe(() => {
    if (session.get("sending")) throw new Error("Listener");
  });

  await expect(planning(session).chat("Like this part")).rejects.toThrow("Listener");
  stop();
  expect(Option.isSome(frameUrl("listener"))).toBe(true);
  takeOff(session, part);

  expect([
    session.get("sending"),
    Option.isNone(frameUrl("listener")),
    post.mock.calls.length,
  ]).toEqual([false, true, 0]);
});
