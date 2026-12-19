import { Effect, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { ShotCheck } from "../core/styleCheckSchema.ts";
import { checkStyleFrames } from "../core/styleCheckStore.ts";
import { McpRun, guardWrite } from "./runGuard.ts";
import { AbsDir, Id, describe, tool, toolRunner } from "./tool.ts";

const ShotFrame = Schema.Struct({
  shot: Schema.NonEmptyString.annotate(describe("shot id, which is also the scene id for its cut")),
  frame: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate(
    describe("representative frame, counted from the start of the shot as planned"),
  ),
});

const ShotNote = Schema.Struct({
  shot: Schema.NonEmptyString.annotate(describe("shot id, which is also the scene id for its cut")),
  note: Schema.String.check(Schema.isMaxLength(500)).annotate(
    describe("why a remaining difference from the style frame is intended, such as motion"),
  ),
});

const CheckStyleFrames = tool("check_style_frames", {
  description:
    "Compare each style-framed cut of a production request with the live film at a representative frame. " +
    "Writes check.json and one pair image per shot in the item's review/style-frames folder: the style frame " +
    "on the left and the rendered video frame on the right. Open each pair image, fix unintended differences " +
    "with compose and render, then call this again before review or resolve. Frames you pass set the checked " +
    "frame per shot; a frame the user chose on the board wins. Pass a note for a shot whose difference is intended.",
  parameters: Schema.Struct({
    id: Id,
    feedbackId: Schema.NonEmptyString.annotate(
      describe("the production request whose approved plan holds the style frames"),
    ),
    frames: Schema.optional(
      Schema.Array(ShotFrame).annotate(
        describe(
          "representative frames to check for specific shots; omitted shots keep their previous choice",
        ),
      ),
    ),
    notes: Schema.optional(
      Schema.Array(ShotNote).annotate(
        describe("why a remaining difference is intended; replaces the note for that shot"),
      ),
    ),
  }),
  success: Schema.Struct({
    dir: AbsDir,
    shots: Schema.Array(ShotCheck),
    notes: Schema.Array(Schema.String).annotate(
      describe("what could not be compared or needs attention"),
    ),
    next: Schema.String,
  }),
  overwrites: true,
  idempotent: true,
});

const hasNote = (shot: ShotCheck) => shot.note !== undefined && shot.note.trim() !== "";

const nextText = (shots: ReadonlyArray<ShotCheck>) => {
  const changed = shots.filter((shot) => shot.state === "changed");
  const differs = shots.filter((shot) => shot.state === "differs" && !hasNote(shot));
  const noted = shots.filter((shot) => shot.state === "differs" && hasNote(shot));
  const parts: string[] = [];

  if (differs.length > 0)
    parts.push(
      "Open each pair image (style frame left, video right). Fix unintended differences — layers that share a box in the style frame must share it at this frame — with compose, render, then call check_style_frames again. For intended motion pass a note for that shot. Resolve the production only after this.",
    );

  if (changed.length > 0) {
    const ids = changed.map((shot) => shot.shot).join(", ");

    parts.push(
      `Changed: ${ids}. A changed cut no longer plays as one continuous part of the film (for example split around another scene, reordered, or missing); restore the scene with that shot id as one continuous part, render, then call check_style_frames again before resolving.`,
    );
  }

  if (parts.length > 0) return parts.join(" ");

  return noted.length > 0
    ? "Remaining differences are noted as intended. Open the pair images once to confirm the look, then resolve."
    : "Every checked cut matches its style frame at its representative frame. Open the pair images once to confirm the look, then resolve.";
};

export const StyleCheckToolkit = Toolkit.make(CheckStyleFrames);

export const styleCheckHandlers = StyleCheckToolkit.toLayer(
  Effect.gen(function* () {
    const mcpRun = yield* McpRun;
    const run = yield* toolRunner;

    return StyleCheckToolkit.of({
      check_style_frames: ({ id, feedbackId, frames, notes }) =>
        run(
          Effect.gen(function* () {
            const { dir, doc, compared } = yield* checkStyleFrames(
              id,
              feedbackId,
              { frames, notes },
              guardWrite(id, feedbackId).pipe(Effect.provideService(McpRun, mcpRun)),
            );

            const result = nextText(doc.shots);

            const next =
              doc.revision === undefined
                ? `Compose the film with the approved style layers and feedbackId ${feedbackId}, render it, then call check_style_frames again.`
                : compared
                  ? result
                  : "Render the film first to compare frames visually. " + result;

            return { dir, shots: doc.shots, notes: doc.notes, next };
          }),
        ),
    });
  }),
);
