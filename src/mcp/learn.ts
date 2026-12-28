import { Effect, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { Workspace } from "../core/workspace.ts";
import { describe, tool, toolRunner } from "./tool.ts";

const Learn = tool("learn", {
  description:
    "Learn what the videos are about from a link (a landing page, an App Store or Google Play listing, a video post) " +
    "or a file or folder on this computer. Saves a first look into the returned folder (pictures, the video with its frames " +
    "and contact sheet) and adds a section for it to about.md. Then read the source more deeply and rewrite that section " +
    "with what matters for the videos.",
  parameters: Schema.Struct({
    source: Schema.String.annotate(describe("a link, or an absolute path to a file or folder")),
  }),
  network: true,
});

export const LearnToolkit = Toolkit.make(Learn);

export const learnHandlers = LearnToolkit.toLayer(
  Effect.gen(function* () {
    const run = yield* toolRunner;

    return LearnToolkit.of({
      learn: ({ source }) =>
        run.write(
          Effect.gen(function* () {
            const [{ ABOUT_FILE }, { learn, learnInputOf }] = yield* Effect.promise(() =>
              Promise.all([import("../core/about.ts"), import("../core/learn.ts")]),
            );

            const ws = yield* Workspace;
            const { learned, warnings } = yield* learn(learnInputOf(source));

            return {
              id: learned.id,
              absDir: yield* ws.abs(learned.dir),
              doc: learned.doc,
              preprocess: learned.preprocess,
              about: yield* ws.abs(ABOUT_FILE),
              warnings,
            };
          }),
        ),
    });
  }),
);
