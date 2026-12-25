import { type Cause, Effect, Predicate, Queue, Schema, Stream } from "effect";

import { CommandFailed } from "./errors.ts";
import type { Item } from "./items.ts";
import type { RenderCommit } from "./renderCommit.ts";
import { inspectScene, joinScenes } from "./sceneMedia.ts";
import { originalDir, originalFile, publishScene, type Sequence } from "./scenes.ts";
import { Workspace } from "./workspace.ts";

export const SCENE_PREFIX = "CutfacScene ";

export const SCENE_HINT =
  "For independent shots, pass scenes (2–32 titles and durations in seconds) in playback order and output as the final MP4 name. In your renderer loop over JSON.parse(process.env.CUTFAC_SCENES), the remaining shots with index (1-based), title, start and duration in seconds, and absolute output. Write each shot as a standalone MP4 with matching H.264 and AAC settings. After closing each file print 'CutfacScene ' plus its index on a flushed stdout line. Cutfac makes each shot editable and joins them. Omit scenes for whole-video commands or individual clip edits.";

export const sceneProgress = (plan: Sequence, index = plan.clips.length + 1) => ({
  batch: plan.batch,
  index: Math.min(index, plan.shots.length),
  total: plan.shots.length,
});

export type SceneReport = (line: string) => Effect.Effect<void>;

const encodeShots = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.JsonObject)));

const finishScene = Effect.fnUntraced(function* (
  parent: Item,
  plan: Sequence,
  commit?: RenderCommit,
) {
  const ws = yield* Workspace;
  const number = plan.clips.length + 1;
  const shot = plan.shots[number - 1];
  const path = originalFile(parent, plan, number);

  if (shot === undefined || !(yield* ws.exists(path))) {
    return yield* new CommandFailed({
      message: `Scene ${number} didn't write its assigned file. ${SCENE_HINT}`,
    });
  }

  const info = yield* inspectScene(path);

  if (Math.abs(info.duration - shot.duration) > 1 / info.fps + 0.01) {
    return yield* new CommandFailed({
      message: `Scene ${number} runs ${info.duration}s, expected ${shot.duration}s. Check the scene range.`,
    });
  }

  if (plan.format !== undefined && plan.format !== info.format) {
    return yield* new CommandFailed({
      message: `Match scene ${number}'s size, frame rate, time base, pixel format and audio to the first scene. Retry with the same scenes and output to resume.`,
    });
  }

  if (commit !== undefined) yield* commit.check;

  return yield* publishScene(parent, plan, info);
});

const remainingShots = Effect.fnUntraced(function* (parent: Item, plan: Sequence) {
  const ws = yield* Workspace;

  return yield* Effect.forEach(plan.shots.slice(plan.clips.length), (shot, i) =>
    Effect.gen(function* () {
      const index = plan.clips.length + i + 1;
      const path = originalFile(parent, plan, index);
      const start = plan.shots.slice(0, index - 1).reduce((sum, part) => sum + part.duration, 0);

      yield* ws.mkdir(originalDir(parent, plan, index));

      if (yield* ws.exists(path)) yield* ws.remove(path);

      return { index, ...shot, start, output: yield* ws.abs(path) };
    }),
  );
});

export const renderScenes = Effect.fn("scenes.render")(
  function* (
    parent: Item,
    initial: Sequence,
    run: (
      env: Readonly<Record<string, string>>,
      report: SceneReport,
    ) => Effect.Effect<number, CommandFailed>,
    advance: (index: number) => Effect.Effect<void>,
    commit?: RenderCommit,
  ) {
    const shots = yield* remainingShots(parent, initial);

    const advanceAfter = (index: number) =>
      index > 0 && index < initial.shots.length ? advance(index + 1) : Effect.void;

    const latest = yield* Effect.reduce(
      shots,
      () => initial,
      (plan, shot, i) =>
        Effect.gen(function* () {
          if (shot.index <= plan.clips.length) return plan;

          // Keep draining stdout while ffprobe verifies the previous scene.
          const ready = yield* Queue.bounded<number, Cause.Done>(shots.length);

          const report: SceneReport = (line) => {
            const index = shots.find((part) => line === SCENE_PREFIX + part.index)?.index ?? 0;

            return Effect.andThen(advanceAfter(index), Effect.asVoid(Queue.offer(ready, index)));
          };

          const command = run(
            {
              CUTFAC_SCENES: yield* encodeShots(shots.slice(i)).pipe(Effect.orDie),
              CUTFAC_SCENE_INDEX: String(shot.index),
              CUTFAC_SCENE_START: String(shot.start),
              CUTFAC_SCENE_DURATION: String(shot.duration),
              CUTFAC_SCENE_OUTPUT: shot.output,
            },
            report,
          ).pipe(Effect.tap(() => Queue.end(ready)));

          const clips = Stream.fromQueue(ready).pipe(
            Stream.runFoldEffect(
              () => plan,
              (current, index) =>
                index === current.clips.length + 1
                  ? finishScene(parent, current, commit)
                  : Effect.fail(
                      new CommandFailed({
                        message: "Report each finished scene once in playback order.",
                      }),
                    ),
            ),
          );

          const [code, next] = yield* Effect.all([command, clips], { concurrency: 2 });

          if (code !== 0)
            return yield* new CommandFailed({
              message: `Render exited with code ${code} after ${next.clips.length} scenes.`,
            });

          // A one-shot command closes its output by exiting and needs no stdout protocol.
          if (next.clips.length > plan.clips.length) return next;

          const published = yield* finishScene(parent, plan, commit);
          yield* advanceAfter(shot.index);

          return published;
        }),
    );

    yield* joinScenes(parent, latest, "originals", commit);

    return 0;
  },
  Effect.mapError((error) =>
    Predicate.isTagged(error, "ExportStopped")
      ? error
      : new CommandFailed({ message: error.message }),
  ),
);
