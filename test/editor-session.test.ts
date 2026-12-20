import { expect, test } from "bun:test";

import { EditorSession } from "../web/src/lib/editor-session.ts";
import { scene, video } from "./cutFixtures.ts";

const live = (revision: string, id = "a") => ({
  film: video([scene(id, 30)]),
  revision,
  assets: {},
  changes: [],
  published: false,
});

test("remembering a composition notifies field listeners once per revision or presence change", () => {
  const session = new EditorSession();
  const one = live("one");
  const two = live("two");

  session.set("media", "other.mp4");

  let told = 0;
  session.subscribe(() => {
    told += 1;
  });

  session.rememberComposition(one);
  expect(told).toBe(1);

  session.rememberComposition(one);
  expect(told).toBe(1);

  session.rememberComposition(live("one"));
  expect(told).toBe(1);

  session.rememberComposition(two);
  expect(told).toBe(2);

  session.rememberComposition(live("two"));
  expect(told).toBe(2);

  session.rememberComposition(null);
  expect(told).toBe(3);

  session.rememberComposition(null);
  expect(told).toBe(3);

  session.rememberComposition(live("one", "b"));
  expect(told).toBe(4);
});

test("a session with no film yet does not notify for a first null composition", () => {
  const session = new EditorSession();
  const one = live("one");

  session.set("media", "other.mp4");

  let told = 0;
  session.subscribe(() => {
    told += 1;
  });

  session.rememberComposition(null);
  expect(told).toBe(0);

  session.rememberComposition(one);
  expect(told).toBe(1);
});
