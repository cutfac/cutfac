import { expect } from "bun:test";

import { Effect } from "effect";

import { saveFilm } from "../src/core/compositionStore.ts";
import { buildEditPrompt } from "../src/core/editPrompt.ts";
import { addFeedback } from "../src/core/items.ts";
import { Workspace } from "../src/core/workspace.ts";
import { scene, video } from "./cutFixtures.ts";
import { testEffect } from "./effect.ts";
import { ask, partOf, storyFilm, storySource } from "./pointerPartSupport.ts";
import { tempWorkspace } from "./support.ts";

const it = testEffect(tempWorkspace());

it.live("the prompt follows a cut after a trim and move, then reports its removal", () =>
  Effect.gen(function* () {
    const { owner, b, cut, revision } = yield* storySource();
    const { feedback } = yield* ask(owner, [partOf(b, cut)]);
    const prompt = buildEditPrompt(owner, feedback);
    const moved = yield* saveFilm(b, video([scene("new"), scene("hero")]), revision);
    const text = yield* prompt;
    expect(text).toContain(
      `Part: cut 3 (0:03.0–0:05.0, frames 90–150 at 30 fps) of the storyboard behind production request ${cut.shot.production} (shot hero), as the user saw it when sending.`,
    );
    expect(text).toContain(
      `Read that cut's intent, line and style frame with get_item({id: "${b.id}"}).`,
    );
    expect(text).toContain("That cut is now at 0:01.0–0:02.0.");
    yield* saveFilm(b, video([scene("new")]), moved);
    expect(yield* prompt).toContain("That cut is no longer in the video.");
  }),
);

it.live("the prompt distinguishes several cuts from a piece until the piece count changes", () =>
  Effect.gen(function* () {
    const split = scene("split", 30, { id: "hero", from: 60, until: 90 });
    const made = video([...storyFilm.scenes, split]);
    const { owner, b, cut, revision, several } = yield* storySource(made);
    const piece = { ...cut.shot, piece: { index: 1, count: 2 } };

    const { feedback } = yield* ask(owner, [
      partOf(b, several),
      partOf(b, { ...cut, shot: piece }),
    ]);

    const prompt = buildEditPrompt(owner, feedback);
    const text = yield* prompt;
    expect(text).toContain("Part: cuts 2, 3 and 4 (0:01.0–0:06.0, frames 30–180 at 30 fps)");
    expect(text).toContain("Those cuts are now at 0:01.0–0:08.0.");
    expect(text).toContain("Part: piece 1 of 2 of cut 3");
    expect(text).toContain("That cut is now at 0:03.0–0:05.0.");
    const third = scene("more", 30, { id: "hero", from: 90, until: 120 });
    yield* saveFilm(b, video([scene("hero"), scene("gap"), split, scene("gap2"), third]), revision);
    const changed = yield* prompt;
    expect(changed).toContain("Those cuts are now at 0:00.0–0:05.0.");
    expect(changed).toContain("That cut is now at 0:00.0–0:05.0.");
  }),
);

it.live("the prompt only calls the picked version current while its revision still matches", () =>
  Effect.gen(function* () {
    const { owner, b, revision } = yield* storySource();
    const { feedback } = yield* ask(owner, [partOf(b, { key: "version", revision })]);
    const prompt = buildEditPrompt(owner, feedback);
    const text = yield* prompt;
    expect(text).toContain(
      "Part: the whole video as of the version the user picked (5 scenes, 0:07.0), as the user saw it when sending.",
    );
    expect(text).toContain("the whole composition as JSON");
    expect(text).toContain("It is the video as it is now.");
    yield* saveFilm(b, { ...storyFilm, width: 180 }, revision);
    const changed = yield* prompt;
    expect(changed).not.toContain("It is the video as it is now.");
    expect(changed).toContain(
      `The video may have changed since that version; read compose({id: "${b.id}"}) for how it is now.`,
    );
  }),
);

it.effect.each([{ state: "missing" }, { state: "corrupt" }, { state: "temporary" }])(
  "a whole version does not offer compose for a $state composition",
  ({ state }) =>
    Effect.gen(function* () {
      const { owner, b, revision } = yield* storySource();
      const { feedback } = yield* ask(owner, [partOf(b, { key: "version", revision })]);
      const ws = yield* Workspace;
      const file = `${b.dir}/composition.json`;

      if (state === "missing") yield* ws.remove(file);
      else if (state === "corrupt") yield* ws.writeText(file, "{");
      else yield* addFeedback(b.id, { body: "Two versions", variants: 2 });
      const text = yield* buildEditPrompt(owner, feedback);

      expect(text).toContain("The video may have changed since that version.");
      expect(text).not.toContain(`compose({id: "${b.id}"})`);
    }),
);
