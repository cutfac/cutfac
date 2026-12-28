import { Context, Effect, Layer, Option, Schema } from "effect";
import { Toolkit } from "effect/ai";

import { ClipCommand } from "../core/clipCommands.ts";
import { clipSpan } from "../core/clipSlice.ts";
import { Composition, FrameIndex, FrameRange, usesGpuFeatures } from "../core/composition.ts";
import { ScenePatch } from "../core/compositionPatch.ts";
import { InvalidRequest } from "../core/errors.ts";
import type { Item } from "../core/items.ts";
import type { RenderState } from "../core/render.ts";
import { PREVIEW_HINT } from "../core/renderProgress.ts";
import { SCENE_HINT, SceneSpecs } from "../core/sceneSchema.ts";
import type { Feedback } from "../core/schema.ts";
import { ComposeMemory } from "./composeMemory.ts";
import type { McpRenders, RenderReport } from "./renderJobs.ts";
import { McpRun, guardWrite } from "./runGuard.ts";
import { Id, describe, tool, toolRunner } from "./tool.ts";

/** Lines of output a result carries when the render didn't fail, enough to see where it is. */
const SHOWN_LINES = 5;

const GPU_FEATURES =
  "GPU films (grade, blur, transforms/spring, styled boxes/images, scene3d) render through Cutfac Desktop on macOS. desktopRender means this item has an authorized Desktop connection, not guaranteed WebGPU or H.264 support.";

const FILM_RENDER =
  "Call render with id and composition set to the exact live revision. For review, pass range:{from:n,until:n+1} for a still MP4 or extend until for a clip; use review_media with output as file and clip-relative seconds. Only for a user-requested final MP4 pass publish:true without range. Full GPU renders require it; legacy CPU renders can omit it.";

const desktopNext = (ready: boolean) =>
  ready
    ? ` Cutfac Desktop is connected and authorized for this item; hardware support is checked during rendering. ${FILM_RENDER}`
    : " No authorized Cutfac Desktop connection. Open this workspace in Cutfac Desktop under the same macOS user. Check the active run and reread compose. If rendering is disabled, report the blocker and keep the draft; do not use a shell renderer. If the run stopped or expired, do not retry.";

const Compose = tool("compose", {
  description:
    "Read this item's editable composition.json and the selections in open edit requests with id alone. Save exactly one of command, patch, film with the latest revision for instant preview. Prefer command for a cut, speed, volume, replacement or layer edit. Pass the feedbackId and current selection range on the command. Do not edit unavailable selections. For a selected interval, patch takes its global range, optional feedbackId and just the changed scenes in full. Keep scene IDs, durations and content outside the interval. Use updated.revision for the next edit. No encoding here. Scenes play in order. Times, offsets, from (inclusive), until (exclusive) and fades count frames, except a 3D model's clipOffset in seconds. 2D layer rotation and gradient angle use degrees; 3D object rotation uses radians. A scene3d layer's toneMappingExposure (0.1 to 4, default 1) is its panel's tone mapping, separate from scene grade.exposure (-4 to 4, default 0). Layers draw in array order at center x,y in pixels. Video fills the scene. Use item-relative files and #RRGGBB. " +
    `${GPU_FEATURES} ${FILM_RENDER}`,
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
  overwrites: true,
});

const Render = tool("render", {
  description:
    `${FILM_RENDER} Omit command, scenes, output and cwd. Set focus to prioritize a frame. ${GPU_FEATURES} ` +
    "Ranges never publish. After a successful final, check_style_frames for approved artwork, then verify_item and review_media. " +
    "For a command-based video instead, pass the render command, folder and media file it writes. Use this tool instead of your shell so progress appears on the board. " +
    "It waits up to 40 seconds; while status is running, call render again with just the id in this session. " +
    `${SCENE_HINT} ${PREVIEW_HINT} ` +
    "On failure check the log. If Desktop access expired, check the workspace and run ownership, then reread compose. Never retry a stopped run or claim an undelivered output.",
  parameters: Schema.Struct({
    id: Id,
    composition: Schema.optional(Schema.NonEmptyString),
    range: Schema.optional(
      FrameRange.annotate(
        describe(
          "Review MP4 only: inclusive from, exclusive until in timeline frames. Omit publish.",
        ),
      ),
    ),
    publish: Schema.optional(
      Schema.Boolean.annotate(
        describe(
          "Set true only for a user-requested final MP4 with composition and no range. Required for a full GPU film.",
        ),
      ),
    ),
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
});

export type RenderCall = typeof Render.parametersSchema.Type;

const NEXT: Record<RenderState["status"], string> = {
  running: "Still rendering. Call render again with just the id in this session to keep waiting.",
  done: "Rendered. Call verify_item, then review_media on the new video.",
  failed: "The render failed. Read the log, fix the cause, and call render again with the command.",
  stopped:
    "The render stopped. Do not claim delivery or retry automatically. Ask before starting again.",
};

type Relations = {
  readonly adoptedPlan: (typeof import("../core/adoption.ts"))["adoptedPlan"];
};

const loadRelations: Effect.Effect<Relations> = Effect.promise(() =>
  import("../core/adoption.ts").then((adoption) => ({ adoptedPlan: adoption.adoptedPlan })),
);

const loadRenders = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const services = yield* Effect.context<Layer.Services<typeof McpRenders.layer>>();

  return yield* Effect.cached(
    Effect.gen(function* () {
      const jobs = yield* Effect.promise(() => import("./renderJobs.ts"));
      const built = yield* Layer.buildWithScope(Layer.fresh(jobs.McpRenders.layer), scope);

      return Context.get(built, jobs.McpRenders);
    }).pipe(Effect.setContext(services), Effect.uninterruptible),
  );
});

const framedShotIds = (feedback: Feedback, relations: Relations) => {
  const creative = feedback.creative;

  if (creative === undefined) return [];
  const plan = Option.getOrUndefined(relations.adoptedPlan(creative));

  if (plan === undefined) return [];

  return plan.shots.flatMap((shot) =>
    shot.id !== undefined && shot.frame !== undefined ? [shot.id] : [],
  );
};

const productionInFilm = (feedback: Feedback, film: Composition, relations: Relations) => {
  const creative = feedback.creative;

  if (creative?.kind !== "produce") return false;

  const framed = framedShotIds(feedback, relations);

  if (framed.length === 0) return false;

  const byScene = creative.adopt !== undefined;

  const present = new Set(film.scenes.map((scene) => (byScene ? scene.id : clipSpan(scene).id)));

  return framed.some((id) => present.has(id));
};

const styleFrameProduction = (source: Item, film: Composition, relations: Relations) =>
  Option.fromUndefinedOr(
    source.doc.feedback.findLast(
      (feedback) => feedback.status === "open" && productionInFilm(feedback, film, relations),
    ),
  );

function nextStep({ state, publication, desktop }: RenderReport, relations: Relations) {
  if (state.status === "done" && state.output?.startsWith("review/ranges/") === true)
    return "Pass output as file to review_media with clip-relative seconds (times:[0], transitions:[] for a still). This review MP4 did not publish or change the master.";

  if (state.status === "failed" && state.revision !== undefined)
    return desktop
      ? "Check the log. If WebGPU or H.264 encoding is unsupported, use a compatible Mac or ask before changing GPU features. Correct any asset errors, then call compose for the latest revision. Do not claim delivery."
      : "Read the log, correct the film or assets, then call compose for the latest revision before rendering.";

  const production = Option.flatMap(publication, ({ item, film }) =>
    styleFrameProduction(item, film, relations),
  );

  if (Option.isSome(production))
    return `Rendered. Call check_style_frames with feedbackId ${production.value.id} before review and resolve, fix unintended differences, then call verify_item and review_media on the new video.`;

  return NEXT[state.status];
}

function report(result: RenderReport, relations: Relations) {
  const { state, now } = result;
  const { progress } = state;

  return {
    status: state.status,
    scene: state.scene,
    revision: state.revision,
    digest: state.digest,
    mixed: state.mixed,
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
    next: nextStep(result, relations),
  };
}

export const RenderToolkit = Toolkit.make(Render, Compose);

/** Renders run in the background between calls, and are killed when the server shuts down. */
export const renderHandlers = RenderToolkit.toLayer(
  Effect.gen(function* () {
    const renders = yield* loadRenders;

    const probe = (id: string) => Effect.flatMap(renders, (current) => current.probe(id));
    const mcpRun = yield* McpRun;
    const memory = yield* ComposeMemory;
    const run = yield* toolRunner;

    return RenderToolkit.of({
      compose: ({ id, film, revision, patch, command, feedbackId }) =>
        run(
          Effect.gen(function* () {
            const [plan, store, items, selection, adoption] = yield* Effect.promise(() =>
              Promise.all([
                import("../plan.ts"),
                import("../core/compositionStore.ts"),
                import("../core/items.ts"),
                import("../core/compositionSelection.ts"),
                import("../core/adoption.ts"),
              ]),
            );

            const relations: Relations = { adoptedPlan: adoption.adoptedPlan };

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
              yield* plan.workOn(id);

              const saved =
                "kind" in change
                  ? yield* store.saveCommand(
                      id,
                      change,
                      revision,
                      "agent",
                      undefined,
                      guard(change.feedbackId),
                    )
                  : yield* store.savePatch(id, change, revision, guard(change.feedbackId));

              const { gpu, ...updated } = saved;

              yield* memory.remember(id, updated.revision);
              const desktopRender = gpu === true ? yield* probe(id) : undefined;

              return {
                updated,
                desktopRender,
                selections: [],
                next:
                  "Preview is live. Use updated.revision for the next change or render. For another take call save_variant first." +
                  (desktopRender === undefined ? "" : desktopNext(desktopRender)),
              };
            }

            const item = yield* items.getItem(id);

            if (film !== undefined) yield* plan.workOn(id);

            const resizedArtwork =
              film !== undefined && feedbackId !== undefined
                ? yield* store.saveProduction(id, film, revision, feedbackId, guard(feedbackId))
                : [];

            if (film !== undefined && feedbackId === undefined)
              yield* store.saveFilm(item, film, revision, undefined, guard(undefined));

            const current = yield* store.liveComposition(item);

            if (Option.isSome(current)) yield* memory.remember(id, current.value.revision);

            const targets = Option.isSome(current)
              ? selection.editSelections(item, current.value)
              : { selections: [], unavailableSelections: [] };

            const gpu = Option.exists(current, (doc) => usesGpuFeatures(doc.film));
            const desktopRender = gpu ? yield* probe(id) : undefined;

            const baseNext =
              resizedArtwork.length > 0
                ? "Saved. Review resizedArtwork before rendering. Planned and actual sizes are [width, height]. Check that co-moving artwork stays aligned. Correct any unintended scale changes with this revision."
                : targets.unavailableSelections.length > 0
                  ? "Some selected clips changed or disappeared. Ask the user to select those requests again. Do not use their old times."
                  : Option.isSome(current)
                    ? "Use this revision and the selection’s current frame range for a command or patch. Preview is live. Save takes with save_variant immediately. Render only when an MP4 is needed."
                    : "Send film with version 1, an unused MP4 output, width, height, fps {num,den} and scenes.";

            const named =
              feedbackId === undefined
                ? undefined
                : item.doc.feedback.find((feedback) => feedback.id === feedbackId);

            const hasStyleFrames =
              film !== undefined &&
              named !== undefined &&
              Option.exists(current, (doc) => productionInFilm(named, doc.film, relations));

            const styleNext =
              hasStyleFrames && feedbackId !== undefined
                ? ` After a successful final render, call check_style_frames with feedbackId ${feedbackId} before review or resolve.`
                : "";

            return {
              composition: Option.getOrUndefined(current),
              desktopRender,
              ...targets,
              ...(resizedArtwork.length > 0 && { resizedArtwork }),
              next:
                baseNext +
                (desktopRender === undefined ? "" : desktopNext(desktopRender)) +
                styleNext,
            };
          }),
        ),
      render: (call) =>
        run.write(
          Effect.gen(function* () {
            const current = yield* renders;
            const result = yield* current.render(call);
            const relations = yield* loadRelations;

            return report(result, relations);
          }),
        ),
    });
  }),
);
