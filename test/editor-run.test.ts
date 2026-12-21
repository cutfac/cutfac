import { expect, test } from "bun:test";

import type { ItemDetail } from "../web/src/api.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import { NO_RUN } from "../web/src/lib/run.ts";

const episode = (id: string, created = "2026-10-01"): ItemDetail => ({
  revisions: { item: "item", planning: "plan", history: "none", kept: "none" },
  id,
  dir: `items/${id}`,
  running: false,
  media: [],
  references: [],
  docs: {},
  doc: { title: id, status: "drafting", sources: [], sessions: {}, feedback: [], created },
  history: { cursor: 0, entries: [], versions: [], heads: {} },
  updatedAt: 0,
});

test("setRun notifies run listeners only on change and never saves a snapshot", async () => {
  const written = { json: "" };

  const sessions = new EditorSessions("/work", null, (value) => {
    written.json = value;
  });

  const session = sessions.open("news");

  session.rememberItem(episode("news"));
  await Promise.resolve();
  written.json = "";

  let runNotified = 0;
  let fieldNotified = 0;

  const unsubscribeRun = session.subscribeRun(() => {
    runNotified += 1;
  });

  session.subscribe(() => {
    fieldNotified += 1;
  });

  const run = { ...NO_RUN, status: "running" as const };

  session.setRun(run);
  expect(session.getRun()).toBe(run);
  expect(runNotified).toBe(1);
  session.setRun(run);
  expect(runNotified).toBe(1);
  session.setRun((current) => ({ ...current, status: "failed" }));
  expect(runNotified).toBe(2);
  expect(fieldNotified).toBe(0);
  await Promise.resolve();
  expect(written.json).toBe("");
  unsubscribeRun();
  session.setRun(NO_RUN);
  expect(runNotified).toBe(2);

  let resets = 0;

  session.subscribeRun(() => {
    resets += 1;
  });
  session.setRun(run);
  session.rememberItem(episode("news", "2026-12-01"));
  expect(session.getRun()).toBe(NO_RUN);
  expect(resets).toBe(2);
});
