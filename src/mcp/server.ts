import { Effect, Layer, Logger } from "effect";
import { McpProtocol, McpServer, type Tool, Toolkit } from "effect/ai";

import { version } from "../../package.json" with { type: "json" };
import { SERVER_NAME } from "../core/serverNames.ts";
import { AppToolkit, appHandlers } from "./app.ts";
import { BriefToolkit, briefHandlers } from "./brief.ts";
import { ComposeMemory } from "./composeMemory.ts";
import { EditsToolkit, editsHandlers } from "./edits.ts";
import { FeedbackPrompt, FeedbackToolkit, feedbackHandlers } from "./feedback.ts";
import { FormatsToolkit, formatsHandlers } from "./formats.ts";
import { HistoryToolkit, historyHandlers } from "./history.ts";
import { ItemsToolkit, itemsHandlers } from "./items.ts";
import { LearnToolkit, learnHandlers } from "./learn.ts";
import { MediaImportToolkit, mediaImportHandlers } from "./mediaImport.ts";
import { OverviewToolkit, overviewHandlers } from "./overview.ts";
import { PlanningToolkit, planningHandlers } from "./planning.ts";
import { RenderToolkit, renderHandlers } from "./render.ts";
import { ReviewToolkit, reviewHandlers } from "./review.ts";
import { McpSession, toolActivity } from "./session.ts";
import { SkillSync, SkillToolkit, skillHandlers } from "./skill.ts";
import { StyleCheckToolkit, styleCheckHandlers } from "./styleCheck.ts";
import { VariantsToolkit, variantsHandlers } from "./variants.ts";

export const MCP_VERSION = version;

const INSTRUCTIONS =
  "Call get_skill and workspace_overview first and act on notices. When available, get_app_state gives desktop focus, playhead (seconds) and selection (time range, cuts, canvas items, pointers). Use show({ id, time }) to navigate in the background. Pass focus: true or call show({}) only when the user explicitly asks to bring Cutfac to the front. Use list_workspaces to find the active root and switch_workspace to change it in a desktop-derived session. For setup use the connection prompt in Settings > AI agents, restart the agent and verify Cutfac is listed. " +
  "Use import_local_media for existing local regular files (media or references), add_video_reference for linked videos. Downloads, questions and analysis alone leave the cut untouched. " +
  "Read planning and storyboard books with get_planning. Use its owner and revision in ifMatch for update_planning and create_film_row. " +
  "Planning requests can start without a brief or topic. Return ideas, an outline, concepts, selected changes or alternatives in resolve_feedback.planning and leave media alone. For production from a plan, pass feedbackId alongside film to compose and preserve shot IDs as scene IDs where possible. " +
  "Use compose for editable films. After command or patch use updated.revision. Save each take with save_variant before editing again; it defaults to your last compose revision. Compare matching clips. Use pick_variant for a whole take, preview_variant_merge then merge_variant for part, restore_edit to roll back. Use undo_item or redo_item for history only when no board run is active. Reread compose after decisions or conflicts. " +
  "Use render on the exact live revision, including GPU films via Cutfac Desktop on macOS. desktopRender means an authorized connection for the item, not guaranteed hardware support. Review with render({id,composition:revision,range:{from:n,until:n+1}}) for a frame or extend until for a clip. Pass output to review_media as file with clip-relative seconds. No verify_item for ranges. " +
  "Only for a requested final MP4 call render({id,composition:revision,publish:true}), never with range. For template outputs use render and [9x16]-style filename prefixes in the item's absDir. While running repeat render({id}). After successful delivery check_style_frames for approved artwork, then verify_item and review_media before resolving. Report blockers, not completion. " +
  "Read brief.md and about.md (their paths are in workspace_overview) before writing copy; when the user changes what the videos are for or where they go, save it with update_brief. Resolve each open feedback entry after addressing it. " +
  "Formats are templates: to turn a link into one, follow the cutfac skill's import steps, then call check_format until it is ready. " +
  "When a Cutfac tool fails in a way that looks like a bug in Cutfac rather than in the request, say so and offer to report it with send_feedback_to_cutfac; " +
  "where that tool is not offered, as in a run from the board, tell the user they can report it by typing /feedback in the chat. " +
  "In the Cutfac app's free version, results carry a freeVersion note on how many videos are left. A FreeLimitReached failure is not a bug: " +
  "tell the user what its message says, and keep working on their existing items.";

const CutfacBoardToolkit = Toolkit.merge(
  OverviewToolkit,
  LearnToolkit,
  ItemsToolkit,
  ReviewToolkit,
  EditsToolkit,
  VariantsToolkit,
  PlanningToolkit,
  HistoryToolkit,
  MediaImportToolkit,
  FormatsToolkit,
  SkillToolkit,
  BriefToolkit,
  RenderToolkit,
  StyleCheckToolkit,
);

export const CutfacToolkit = Toolkit.merge(CutfacBoardToolkit, FeedbackToolkit);

const registerTrackedToolkit = <Tools extends Record<string, Tool.Any>>(
  toolkit: Toolkit.Toolkit<Tools>,
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const session = yield* McpSession;

      yield* McpServer.registerToolkit(toolkit).pipe(
        Effect.provideService(McpServer.McpServer, {
          ...server,
          addTool: (options) =>
            server.addTool({
              ...options,
              handle: (payload) =>
                session.track(toolActivity(options.tool.name, payload), options.handle(payload)),
            }),
        }),
      );
    }),
  ).pipe(Layer.provide(McpServer.McpServer.layer));

/**
 * The workspace tools over stdio. Stdout carries the protocol, so logs go to stderr.
 * Needs the workspace, Stdio, and the platform services the core uses.
 */
export const makeMcpLayer = (
  options: { readonly feedback?: boolean; readonly external?: boolean } = {},
) => {
  const tools =
    options.feedback === false
      ? registerTrackedToolkit(CutfacBoardToolkit)
      : Layer.mergeAll(registerTrackedToolkit(CutfacToolkit), FeedbackPrompt).pipe(
          Layer.provide(feedbackHandlers),
        );

  const enabled =
    options.external === true
      ? Layer.merge(tools, registerTrackedToolkit(AppToolkit).pipe(Layer.provide(appHandlers)))
      : tools;

  return enabled.pipe(
    Layer.provide(
      Layer.mergeAll(
        overviewHandlers,
        learnHandlers,
        itemsHandlers,
        reviewHandlers,
        editsHandlers,
        variantsHandlers,
        planningHandlers,
        historyHandlers,
        mediaImportHandlers,
        formatsHandlers,
        skillHandlers,
        briefHandlers,
        renderHandlers,
        styleCheckHandlers,
      ),
    ),
    Layer.provide(ComposeMemory.layer),
    Layer.provide(
      McpServer.layerStdio({
        name: SERVER_NAME,
        version: MCP_VERSION,
        instructions: INSTRUCTIONS,
        protocols: [
          McpProtocol.v2025_11_25,
          McpProtocol.v2025_06_18,
          McpProtocol.v2025_03_26,
          McpProtocol.v2024_11_05,
        ],
      }),
    ),
    // Skill sync starts in the background while stdio starts up; get_skill and workspace_overview await SkillSync.ready.
    Layer.provide(SkillSync.layer),
    Layer.provide(Layer.succeed(Logger.LogToStderr, true)),
  );
};

export const mcpLayer = makeMcpLayer();
