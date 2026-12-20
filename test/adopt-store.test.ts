import { describe, expect, test } from "bun:test";

import type { AdoptionPreview, AdoptionPreviewRequest } from "../src/core/adoptionSchema.ts";
import type { Concept } from "../src/core/storyboard.ts";
import {
  adoptEntry,
  clearAdopt,
  flushAdoptPreview,
  requestAdopt as requestStoredAdopt,
  selectAdoptShots,
  type AdoptRequest,
  type AdoptState,
} from "../web/src/lib/adopt-store.ts";
import { shotOf } from "./adoptionFixtures.ts";

const plan = (cuts: Concept["shots"]): Concept => ({ title: "Row", why: "Why", shots: cuts });

const lineShot = (id: string, line: string) => ({ ...shotOf(id, 1), line });

const cut = (shot: string, number: number, scene: number, start: number, end: number) => ({
  shot,
  number,
  scene,
  start,
  end,
  seconds: Number((end - start).toFixed(2)),
});

const preview = (fields: Partial<AdoptionPreview> = {}): AdoptionPreview => ({
  revision: "rev",
  cuts: [],
  blocked: [],
  shift: 0,
  moved: [],
  touched: [],
  sound: false,
  ...fields,
});

const pendingPreview = () => new Promise<AdoptionPreview>(() => {});

const deferredPreview = () => {
  let resolve!: (preview: AdoptionPreview) => void;

  const promise = new Promise<AdoptionPreview>((res) => {
    resolve = res;
  });

  return { promise, resolve };
};

const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

const previewLoader = () => {
  const replies: Array<ReturnType<typeof deferredPreview>> = [];
  const calls: AdoptionPreviewRequest[] = [];

  const load = (_itemId: string, request: AdoptionPreviewRequest) => {
    calls.push(request);
    const reply = deferredPreview();

    replies.push(reply);

    return reply.promise;
  };

  return { calls, replies, load };
};

describe("the adopt flow store across a remount", () => {
  const request: AdoptRequest = {
    key: "prompt-key",
    source: "prompt",
    base: "v1",
    shots: ["s1"],
    plan: plan([lineShot("s1", "new")]),
  };

  test("an entry held by a render survives the old tree's last unsubscribe", () => {
    const itemId = "item-remount";
    const entry = adoptEntry(itemId);
    const first = entry.subscribe(() => {});

    first();

    const received: Array<AdoptState | undefined> = [];
    const second = entry.subscribe(() => received.push(entry.snapshot()));

    requestStoredAdopt(itemId, request, pendingPreview);

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ key: "prompt-key", loading: true });
    expect(entry.snapshot()).toMatchObject({ key: "prompt-key", loading: true });

    second();
    clearAdopt(itemId);
  });

  test("a late subscribe re-registers an entry the map no longer holds", () => {
    const itemId = "item-late";
    const entry = adoptEntry(itemId);

    clearAdopt(itemId);
    const received: Array<AdoptState | undefined> = [];
    const stop = entry.subscribe(() => received.push(entry.snapshot()));

    requestStoredAdopt(itemId, request, pendingPreview);

    expect(received).toHaveLength(1);
    expect(entry.snapshot()).toMatchObject({ key: "prompt-key", loading: true });

    stop();
    clearAdopt(itemId);
  });
});

describe("choosing which cuts to apply", () => {
  const subsetPlan = plan([
    lineShot("s1", "new 1"),
    lineShot("s2", "new 2"),
    lineShot("s3", "new 3"),
  ]);

  test("picking fewer cuts re-requests the preview for the subset and keeps the old one while loading", async () => {
    const itemId = "item-subset";
    const entry = adoptEntry(itemId);
    const { calls, replies, load } = previewLoader();

    const request: AdoptRequest = {
      key: "k",
      source: "row",
      base: "v1",
      shots: ["s1", "s2"],
      plan: subsetPlan,
    };

    requestStoredAdopt(itemId, request, load);
    expect(entry.snapshot()).toMatchObject({
      shots: ["s1", "s2"],
      selected: ["s1", "s2"],
      loading: true,
    });

    const whole = preview({ cuts: [cut("s1", 1, 1, 0, 2), cut("s2", 2, 2, 2, 4)] });

    replies[0]!.resolve(whole);
    await flush();
    expect(entry.snapshot()).toMatchObject({ loading: false, preview: whole });

    selectAdoptShots(itemId, "k", ["s3", "s2"]);
    expect(entry.snapshot()).toMatchObject({
      selected: ["s2"],
      loading: true,
      preview: whole,
    });
    expect(calls).toHaveLength(1);

    flushAdoptPreview(itemId);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ base: "v1", shots: ["s2"], plan: subsetPlan });

    const one = preview({ cuts: [cut("s2", 2, 2, 2, 4)] });

    replies[1]!.resolve(one);
    await flush();
    expect(entry.snapshot()).toMatchObject({ selected: ["s2"], loading: false, preview: one });
    clearAdopt(itemId);
  });

  test("a late reply for an earlier selection doesn't overwrite the newer preview", async () => {
    const itemId = "item-stale-subset";
    const entry = adoptEntry(itemId);
    const { calls, replies, load } = previewLoader();

    requestStoredAdopt(
      itemId,
      { key: "k", source: "prompt", base: "v1", shots: ["s1", "s2"], plan: subsetPlan },
      load,
    );

    const whole = preview({ cuts: [cut("s1", 1, 1, 0, 2), cut("s2", 2, 2, 2, 4)] });

    replies[0]!.resolve(whole);
    await flush();

    selectAdoptShots(itemId, "k", ["s1"]);
    flushAdoptPreview(itemId);
    expect(calls[1]?.shots).toEqual(["s1"]);

    selectAdoptShots(itemId, "k", ["s2"]);
    expect(entry.snapshot()).toMatchObject({ selected: ["s2"], loading: true, preview: whole });

    const stale = preview({ cuts: [cut("s1", 1, 1, 0, 2)] });

    replies[1]!.resolve(stale);
    await flush();
    expect(entry.snapshot()).toMatchObject({ selected: ["s2"], loading: true, preview: whole });

    flushAdoptPreview(itemId);
    expect(calls).toHaveLength(3);
    expect(calls[2]?.shots).toEqual(["s2"]);

    const fresh = preview({ cuts: [cut("s2", 2, 2, 2, 4)] });

    replies[2]!.resolve(fresh);
    await flush();
    expect(entry.snapshot()).toMatchObject({ loading: false, preview: fresh });
    clearAdopt(itemId);
  });

  test("picking nothing asks for no preview and clearing the entry drops a pending request", async () => {
    const itemId = "item-empty-subset";
    const entry = adoptEntry(itemId);
    const { calls, replies, load } = previewLoader();

    requestStoredAdopt(
      itemId,
      { key: "k", source: "row", base: "v1", shots: ["s1", "s2"], plan: subsetPlan },
      load,
    );

    const whole = preview({ cuts: [cut("s1", 1, 1, 0, 2), cut("s2", 2, 2, 2, 4)] });

    replies[0]!.resolve(whole);
    await flush();

    selectAdoptShots(itemId, "k", []);
    expect(entry.snapshot()).toMatchObject({ selected: [], loading: false, preview: whole });

    flushAdoptPreview(itemId);
    expect(calls).toHaveLength(1);

    selectAdoptShots(itemId, "k", ["s2"]);
    clearAdopt(itemId);
    flushAdoptPreview(itemId);
    expect(calls).toHaveLength(1);
  });

  test("returning to the cuts the kept preview covers clears the pending check without loading", async () => {
    const itemId = "item-recheck";
    const entry = adoptEntry(itemId);
    const { calls, replies, load } = previewLoader();

    requestStoredAdopt(
      itemId,
      { key: "k", source: "row", base: "v1", shots: ["s1", "s2"], plan: subsetPlan },
      load,
    );

    const whole = preview({ cuts: [cut("s1", 1, 1, 0, 2), cut("s2", 2, 2, 2, 4)] });

    replies[0]!.resolve(whole);
    await flush();

    selectAdoptShots(itemId, "k", ["s1"]);
    expect(entry.snapshot()).toMatchObject({ selected: ["s1"], loading: true, preview: whole });

    selectAdoptShots(itemId, "k", ["s1", "s2"]);
    expect(entry.snapshot()).toMatchObject({
      selected: ["s1", "s2"],
      loading: false,
      preview: whole,
    });

    flushAdoptPreview(itemId);
    expect(calls).toHaveLength(1);

    selectAdoptShots(itemId, "k", ["s2"]);
    flushAdoptPreview(itemId);
    expect(calls).toHaveLength(2);

    selectAdoptShots(itemId, "k", ["s1", "s2"]);
    expect(entry.snapshot()).toMatchObject({
      selected: ["s1", "s2"],
      loading: false,
      preview: whole,
    });

    replies[1]!.resolve(preview({ cuts: [cut("s2", 2, 2, 2, 4)] }));
    await flush();
    expect(entry.snapshot()).toMatchObject({
      selected: ["s1", "s2"],
      loading: false,
      preview: whole,
    });
    clearAdopt(itemId);
  });
});
