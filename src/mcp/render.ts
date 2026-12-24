import { Clock, Effect, Layer, Option, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { adoptedPlan } from "../core/adoption.ts";
import { ClipCommand } from "../core/clipCommands.ts";
import { clipSpan } from "../core/clipSlice.ts";
import {
  Composition,
  COMPOSITION_COMMAND,
  FrameIndex,
  FrameRange,
  LiveComposition,
  usesGpuFeatures,
} from "../core/composition.ts";
import { exportPlan } from "../core/compositionExport.ts";
import { ScenePatch } from "../core/compositionPatch.ts";
import { editSelections } from "../core/compositionSelection.ts";
import {
  liveComposition,
  saveFilm,
  saveProduction,
  savePatch,
  saveCommand,
} from "../core/compositionStore.ts";
import { Conflict, InvalidRequest } from "../core/errors.ts";
import { GPU_RENDERER_UNAVAILABLE } from "../core/gpuFrameExporter.ts";
import { type Item, getItem } from "../core/items.ts";
import { isPlanning } from "../core/planningResult.ts";
import { RENDER_STATUSES, Renders, type RenderState } from "../core/render.ts";
import { PREVIEW_HINT, RENDER_STAGES, RENDER_UNITS } from "../core/renderProgress.ts";
import { SCENE_HINT } from "../core/sceneRender.ts";
import { SceneProgress, SceneSpecs } from "../core/sceneSchema.ts";
import { type Feedback, Region } from "../core/schema.ts";
import { workOn } from "../plan.ts";
import { ComposeMemory } from "./composeMemory.ts";
import { McpRun, guardWrite } from "./runGuard.ts";
import { Id, describe, tool, toolRunner } from "./tool.ts";

/**
 * How long one call waits for the render to end. Under the minute Codex gives a tool call, so a
 * long render takes a few calls instead of failing one.
 */
const WAIT = "40 seconds";

/** Lines of output a result carries when the render didn't fail, enough to see where it is. */
const SHOWN_LINES = 5;

const GPU_FEATURES =
  "GPU features (grade, blur, transforms/spring, styled boxes/images, scene3d) need WebGPU preview and Cutfac Desktop's WebCodecs GPU renderer for export; a headless or CLI render cannot encode them.";

const GPU_HANDOFF =
  "This film needs Cutfac Desktop's GPU renderer; a headless or CLI render cannot encode it. Cutfac Desktop refuses export while an agent run is active: finish this run first, then export from Cutfac Desktop; defer output-dependent verify/review and do not claim the video done until export completes.";

const Compose = tool("compose", {
  description:
    "Read this item's editable composition.json and the selections in open edit requests with id alone. Save exactly one of command, patch, film with the latest revision for instant preview. Prefer command for a cut, speed, volume, replacement or layer edit. Pass the feedbackId and current selection range on the command. Do not edit unavailable selections. For a selected interval, patch takes its global range, optional feedbackId and just the changed scenes in full. Keep scene IDs, durations and content outside the interval. Use updated.revision for the next edit. No encoding here. Scenes play in order. Times, offsets, from (inclusive), until (exclusive) and fades count frames, except a 3D model's clipOffset in seconds. 2D layer rotation and gradient angle use degrees; 3D object rotation uses radians. A scene3d layer's toneMappingExposure (0.1 to 4, default 1) is its panel's tone mapping, separate from scene grade.exposure (-4 to 4, default 0). Layers draw in array order at center x,y in pixels. Video fills the scene. Use item-relative files and #RRGGBB. " +
    `${GPU_FEATURES} ` +
    "Otherwise call render with composition set to the returned revision for incremental MP4 output.",
  parameters: Schema.Struct({
    id: Id,
    film: Schema.optional(Composition),
    feedbackId: Schema.optional(Schema.NonEmptyString).annotate(
      describe(
        "With film, the open production request whose approved plan this creates. Keep approved style frame IDs and layers. Omitted image stacks are added to matching scene IDs. For patch and command, use their own feedbackId.",
      ),
    ),
    patch: Schema.optional(ScenePatch),
    command: Schema.optional(ClipCommand),
    revision: Schema.optional(Schema.String),
  }),
  success: Schema.Struct({
    composition: Schema.optional(LiveComposition),
    resizedArtwork: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          shot: Schema.String,
          layer: Schema.String,
          planned: Schema.Array(Schema.Int),
          actual: Schema.Array(Schema.Int),
        }),
      ),
    ),
    updated: Schema.optional(
      Schema.Struct({ revision: Schema.String, changes: Schema.Array(FrameRange) }),
    ),
    unavailableSelections: Schema.optionalKey(Schema.Array(Schema.String)),
    selections: Schema.Array(
      Schema.Struct({
        feedbackId: Schema.String,
        revision: Schema.optional(Schema.String),
        range: FrameRange,
        scenes: Schema.Array(Schema.String),
        layers: Schema.optionalKey(
          Schema.Array(Schema.Struct({ sceneId: Schema.String, layerId: Schema.String })),
        ),
        region: Schema.optional(Region),
      }),
    ),
    next: Schema.String,
  }),
  overwrites: true,
});

const Render = tool("render", {
  description:
    "For an editable film, pass composition (the revision returned by compose), optionally range in frames for a review clip. Omit command, scenes, output and cwd. Set focus to prioritize a frame. " +
    `${GPU_FEATURES} ` +
    "Run the item's render command and wait for it, so the user watches its progress beside the preview on the board. " +
    "Render through this tool instead of your shell. Pass the command (such as the format's `render` command), the folder to run it in, " +
    "and the media file it writes. It waits up to 40 seconds; while status is running, call render again with just the id to keep waiting. " +
    `${SCENE_HINT} ${PREVIEW_HINT} ` +
    "A failed render returns the end of its output, so fix the cause and call it again.",
  parameters: Schema.Struct({
    id: Id,
    composition: Schema.optional(Schema.NonEmptyString),
    range: Schema.optional(FrameRange),
    focus: Schema.optional(FrameIndex),
    scenes: Schema.optional(
      SceneSpecs.annotate(
        describe(
          "Independent shots in order, each with a short title and duration in seconds. Only for renderers supporting CUTFAC_SCENES or CUTFAC_SCENE_OUTPUT.",
        ),
      ),
    ),
    command: Schema.optional(
      Schema.String.annotate(
        describe(
          "shell command that renders the video; leave out to keep waiting on the current render",
        ),
      ),
    ),
    cwd: Schema.optional(
      Schema.String.annotate(
        describe("folder to run it in, absolute or workspace-relative; default the workspace root"),
      ),
    ),
    output: Schema.optional(
      Schema.String.annotate(
        describe("the media file it writes, such as [9x16]v2.mp4 in the item folder"),
      ),
    ),
    label: Schema.optional(
      Schema.String.annotate(describe("which version this is when you make several, such as v2")),
    ),
  }),
  success: Schema.Struct({
    scene: Schema.optional(SceneProgress),
    reuse: Schema.optional(Schema.Struct({ encoded: Schema.Int, reused: Schema.Int })),
    status: Schema.Literals(RENDER_STATUSES),
    stage: Schema.Literals(RENDER_STAGES),
    percent: Schema.optional(Schema.Finite.annotate(describe("of the stage, 0 to 100"))),
    done: Schema.optional(Schema.Finite),
    total: Schema.optional(Schema.Finite),
    unit: Schema.optional(Schema.Literals(RENDER_UNITS)),
    seconds: Schema.Finite.annotate(describe("how long it has run")),
    code: Schema.optional(Schema.Finite.annotate(describe("the command's exit code"))),
    output: Schema.optional(Schema.String),
    log: Schema.Array(Schema.String).annotate(describe("the last lines it printed")),
    next: Schema.String,
  }),
});

const NEXT: Record<RenderState["status"], string> = {
  running: "Still rendering. Call render again with just the id to keep waiting.",
  done: "Rendered. Call verify_item, then review_media on the new video.",
  failed: "The render failed. Read the log, fix the cause, and call render again with the command.",
  stopped:
    "The render was stopped, by the user or because its agent quit. Ask before starting it again.",
};

const framedShotIds = (feedback: Feedback) => {
  const creative = feedback.creative;

  if (creative === undefined) return [];
  const plan = Option.getOrUndefined(adoptedPlan(creative));

  if (plan === undefined) return [];

  return plan.shots.flatMap((shot) =>
    shot.id !== undefined && shot.frame !== undefined ? [shot.id] : [],
  );
};

const productionInFilm = (feedback: Feedback, film: Composition) => {
  const creative = feedback.creative;

  if (creative?.kind !== "produce") return false;

  const framed = framedShotIds(feedback);

  if (framed.length === 0) return false;

  const byScene = creative.adopt !== undefined;
  const present = new Set(film.scenes.map((scene) => (byScene ? scene.id : clipSpan(scene).id)));

  return framed.some((id) => present.has(id));
};

const styleFrameProduction = (source: Item, film: Composition) =>
  Option.fromUndefinedOr(
    source.doc.feedback.findLast(
      (feedback) => feedback.status === "open" && productionInFilm(feedback, film),
    ),
  );

/** The render as the agent reads it: where it is, how long it took, and what to do next. */
const report = Effect.fnUntraced(function* (state: RenderState, now: number) {
  const { progress } = state;
  const gpuExporterMissing = state.log.includes(GPU_RENDERER_UNAVAILABLE);

  const base =
    state.status === "done" && state.output?.startsWith("review/ranges/") === true
      ? "Pass output as file to review_media with clip-relative times. The master did not change."
      : state.status === "failed" && state.revision !== undefined
        ? gpuExporterMissing
          ? `${GPU_HANDOFF} Read the log for any other error.`
          : "Read the log, correct the film or assets, then call compose for the latest revision before rendering."
        : NEXT[state.status];

  let next = base;

  if (
    state.status === "done" &&
    state.command === COMPOSITION_COMMAND &&
    state.output?.startsWith("review/ranges/") !== true
  ) {
    const item = yield* getItem(state.item).pipe(Effect.option);

    if (Option.isSome(item)) {
      const live = yield* liveComposition(item.value).pipe(
        Effect.orElseSucceed(() => Option.none<LiveComposition>()),
      );

      const production = Option.flatMap(live, (doc) => styleFrameProduction(item.value, doc.film));

      if (Option.isSome(production))
        next = `Rendered. Call check_style_frames with feedbackId ${production.value.id} before review and resolve, fix unintended differences, then call verify_item, then review_media on the new video.`;
    }
  }

  return {
    status: state.status,
    scene: state.scene,
    reuse: state.reuse,
    stage: progress.stage,
    percent: progress.percent === undefined ? undefined : Math.round(progress.percent * 100),
    done: progress.done,
    total: progress.total,
    unit: progress.unit,
    seconds: Math.round(((state.endedAt ?? now) - state.startedAt) / 1000),
    code: state.code,
    output: state.output,
    log: state.status === "failed" ? state.log : state.log.slice(-SHOWN_LINES),
    next,
  };
});

export const RenderToolkit = Toolkit.make(Render, Compose);

/** Renders run in the background between calls, and are killed when the server shuts down. */
export const renderHandlers = RenderToolkit.toLayer(
  Effect.gen(function* () {
    const renders = yield* Renders;
    const mcpRun = yield* McpRun;
    const memory = yield* ComposeMemory;
    const run = yield* toolRunner;

    return RenderToolkit.of({
      compose: ({ id, film, revision, patch, command, feedbackId }) =>
        run(
          Effect.gen(function* () {
            if (feedbackId !== undefined && film === undefined)
              return yield* new InvalidRequest({
                message: "Supply feedbackId here only with film for a production request.",
              });
            const change = command ?? patch;

            const guard = (target: string | undefined) =>
              guardWrite(id, target).pipe(Effect.provideService(McpRun, mcpRun));

            if (change !== undefined) {
              if (
                film !== undefined ||
                revision === undefined ||
                (patch !== undefined && command !== undefined)
              )
                return yield* new InvalidRequest({
                  message: "Send the latest revision with one command or patch, without film.",
                });
              yield* workOn(id);

              const saved =
                "kind" in change
                  ? yield* saveCommand(
                      id,
                      change,
                      revision,
                      "agent",
                      undefined,
                      guard(change.feedbackId),
                    )
                  : yield* savePatch(id, change, revision, guard(change.feedbackId));

              const { gpu, ...updated } = saved;

              yield* memory.remember(id, updated.revision);

              return {
                updated,
                selections: [],
                next:
                  gpu === true
                    ? `Preview is live. Use updated.revision for the next change. For another take call save_variant first. ${GPU_HANDOFF}`
                    : "Preview is live. Use updated.revision for the next change or render. For another take call save_variant first.",
              };
            }

            const item = yield* getItem(id);

            if (film !== undefined) yield* workOn(id);

            const resizedArtwork =
              film !== undefined && feedbackId !== undefined
                ? yield* saveProduction(id, film, revision, feedbackId, guard(feedbackId))
                : [];

            if (film !== undefined && feedbackId === undefined)
              yield* saveFilm(item, film, revision, undefined, guard(undefined));

            const current = yield* liveComposition(item);

            if (Option.isSome(current)) yield* memory.remember(id, current.value.revision);

            const targets = Option.isSome(current)
              ? editSelections(item, current.value)
              : { selections: [], unavailableSelections: [] };

            const gpu = Option.exists(current, (doc) => usesGpuFeatures(doc.film));

            const baseNext =
              resizedArtwork.length > 0
                ? "Saved. Review resizedArtwork before rendering. Planned and actual sizes are [width, height]. Check that co-moving artwork stays aligned. Correct any unintended scale changes with this revision." +
                  (gpu ? ` ${GPU_HANDOFF}` : "")
                : targets.unavailableSelections.length > 0
                  ? "Some selected clips changed or disappeared. Ask the user to select those requests again. Do not use their old times." +
                    (gpu ? ` ${GPU_HANDOFF}` : "")
                  : Option.isSome(current)
                    ? gpu
                      ? `Use this revision and the selection’s current frame range for a command or patch. Preview is live. Save takes with save_variant immediately. ${GPU_HANDOFF}`
                      : "Use this revision and the selection’s current frame range for a command or patch. Preview is live. Save takes with save_variant immediately. Render this revision only when an MP4 is needed."
                    : "Send film with version 1, an unused MP4 output, width, height, fps {num,den} and scenes.";

            const named =
              feedbackId === undefined
                ? undefined
                : item.doc.feedback.find((feedback) => feedback.id === feedbackId);

            const hasStyleFrames =
              film !== undefined &&
              named !== undefined &&
              Option.exists(current, (doc) => productionInFilm(named, doc.film));

            const styleNext =
              hasStyleFrames && feedbackId !== undefined
                ? gpu
                  ? ` After the export, call check_style_frames with feedbackId ${feedbackId} before review or resolve.`
                  : ` Render, then call check_style_frames with feedbackId ${feedbackId} before review or resolve.`
                : "";

            return {
              composition: Option.getOrUndefined(current),
              ...targets,
              ...(resizedArtwork.length > 0 && { resizedArtwork }),
              next: baseNext + styleNext,
            };
          }),
        ),
      render: ({ id, command, cwd, output, label, scenes, composition, range, focus }) =>
        run(
          Effect.gen(function* () {
            const current = yield* renders.current(id);

            if (composition !== undefined) {
              if (
                command !== undefined ||
                scenes !== undefined ||
                cwd !== undefined ||
                output !== undefined
              )
                return yield* new InvalidRequest({
                  message: "A composition render uses its own output and renderer.",
                });
              const source = yield* getItem(id);
              const plan = yield* exportPlan(source, composition, range, focus);

              const inEdit = source.doc.feedback.some(
                (f) =>
                  !isPlanning(f) &&
                  f.status === "open" &&
                  (f.media === undefined || f.media === plan.output),
              );

              if (Option.isNone(current)) {
                yield* workOn(id);
                yield* guardWrite(id, undefined);
                yield* renders.start({
                  item: id,
                  command: COMPOSITION_COMMAND,
                  composition: { ...plan, record: !inEdit },
                  label,
                });
              } else if (
                current.value.revision !== composition ||
                current.value.output !== plan.output ||
                current.value.label !== label
              ) {
                return yield* new Conflict({
                  message: "A different render is running. Wait with id alone.",
                });
              }
            } else if (range !== undefined || focus !== undefined)
              return yield* new InvalidRequest({
                message: "Pass a composition revision to render frames.",
              });

            // A call repeating the running render's command only waits on it, as a retry would.
            if (command !== undefined && Option.isNone(current)) {
              yield* workOn(id);
              yield* guardWrite(id, undefined);
              yield* renders.start({ item: id, command, cwd, output, label, scenes });
            } else if (
              command !== undefined &&
              Option.isSome(current) &&
              (current.value.command !== command || current.value.label !== label)
            ) {
              return yield* new Conflict({
                message: `${id} is already rendering ${current.value.label ?? "a version"}; call render with just the id to wait for it first`,
              });
            }

            const state = yield* renders.wait(id, WAIT);

            if (Option.isNone(state)) {
              return yield* new InvalidRequest({
                message: `${id} has no render yet; pass the command to start one`,
              });
            }

            return yield* report(state.value, yield* Clock.currentTimeMillis);
          }),
        ),
    });
  }),
).pipe(Layer.provide(Renders.layer));
