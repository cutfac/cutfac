import { expect, test } from "bun:test";

import { SourceStatuses } from "../web/src/lib/playback-status.ts";

const film = { num: 30, den: 1 };

test("a pending probe dropped before replying is cleared so the url can probe again", () => {
  const statuses = new SourceStatuses();

  statuses.beginProbe("U", film);
  expect(statuses.status("U")).toBe("pending");

  statuses.drop("U", true);
  expect(statuses.status("U")).toBe("pending");

  statuses.drop("U", false);
  expect(statuses.status("U")).toBeUndefined();
  expect(statuses.has("U")).toBe(false);

  statuses.beginProbe("U", film);
  expect(statuses.status("U")).toBe("pending");
});

test("a pending entry with no live opener is cleared and can be re-probed", () => {
  const statuses = new SourceStatuses();

  statuses.beginProbe("U", film);
  expect(statuses.orphan("U", false)).toBe(true);
  expect(statuses.status("U")).toBeUndefined();

  statuses.beginProbe("U", film);
  expect(statuses.orphan("U", true)).toBe(false);
  expect(statuses.status("U")).toBe("pending");
});

test("a rate resolves pending to ok even when the probe was bound to a stream", () => {
  const statuses = new SourceStatuses();

  statuses.beginProbe("U", film);
  expect(statuses.takeProbeFilm("U")).toEqual(film);
  expect(statuses.rateKnown("U")).toBe(false);
  statuses.rate("U", 24);
  expect(statuses.status("U")).toBe("ok");
  expect(statuses.fps("U")).toBe(24);
  expect(statuses.rateKnown("U")).toBe(true);

  statuses.beginProbe("V", film);
  statuses.openedOk("V", false);
  expect(statuses.status("V")).toBe("pending");
  statuses.rate("V", 30);
  expect(statuses.status("V")).toBe("ok");
  expect(statuses.fps("V")).toBe(30);

  statuses.beginProbe("W", film);
  statuses.openedOk("W", true);
  expect(statuses.status("W")).toBe("ok");
  expect(statuses.fps("W")).toBeNull();
  expect(statuses.rateKnown("W")).toBe(false);
  expect(statuses.orphan("W", false)).toBe(true);
  expect(statuses.status("W")).toBeUndefined();

  statuses.openedOk("B", true);
  expect(statuses.orphan("B", true)).toBe(false);
  expect(statuses.orphan("B", false)).toBe(true);
  expect(statuses.status("B")).toBeUndefined();
});

test("a rate reply never downgrades a known fps to null", () => {
  const statuses = new SourceStatuses();

  statuses.rate("U", 24);
  statuses.rate("U", null);
  expect(statuses.fps("U")).toBe(24);
  expect(statuses.status("U")).toBe("ok");
  expect(statuses.rateKnown("U")).toBe(true);

  statuses.rate("N", null);
  expect(statuses.fps("N")).toBeNull();
  expect(statuses.rateKnown("N")).toBe(true);
  statuses.rate("N", 30);
  expect(statuses.fps("N")).toBe(30);
});

test("retry clears failed and pending entries but keeps known ok and unsupported results", () => {
  const statuses = new SourceStatuses();

  statuses.unsupported("unsupported");
  statuses.failed("failed");
  statuses.beginProbe("pending", film);
  statuses.openedOk("ok", true);
  statuses.rate("ok", 30);

  statuses.retry();

  expect(statuses.status("unsupported")).toBe("unsupported");
  expect(statuses.status("failed")).toBeUndefined();
  expect(statuses.status("pending")).toBeUndefined();
  expect(statuses.status("ok")).toBe("ok");
  expect(statuses.fps("ok")).toBe(30);

  statuses.drop("ok", false);
  expect(statuses.status("ok")).toBe("ok");

  statuses.rate("unknown-rate", null);
  statuses.retry();
  expect(statuses.status("unknown-rate")).toBe("ok");
  expect(statuses.fps("unknown-rate")).toBeNull();
});
