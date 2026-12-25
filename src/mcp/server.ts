import { Layer, Logger } from "effect";
import { McpProtocol, McpServer, Toolkit } from "effect/ai";

import { version } from "../../package.json" with { type: "json" };
import { SERVER_NAME } from "../core/agents.ts";
import { BriefToolkit, briefHandlers } from "./brief.ts";
import { ComposeMemory } from "./composeMemory.ts";
import { EditsToolkit, editsHandlers } from "./edits.ts";
import { FeedbackPrompt, FeedbackToolkit, feedbackHandlers } from "./feedback.ts";
import { FormatsToolkit, formatsHandlers } from "./formats.ts";
import { ItemsToolkit, itemsHandlers } from "./items.ts";
import { LearnToolkit, learnHandlers } from "./learn.ts";
import { OverviewToolkit, overviewHandlers } from "./overview.ts";
import { RenderToolkit, renderHandlers } from "./render.ts";
import { ReviewToolkit, reviewHandlers } from "./review.ts";
import { SkillSync, SkillToolkit, skillHandlers } from "./skill.ts";
import { StyleCheckToolkit, styleCheckHandlers } from "./styleCheck.ts";

export const MCP_VERSION = version;

const INSTRUCTIONS =
  "Cutfac workspace tools. Start with workspace_overview and act on its notices first. Items, learned sources, and formats are folders on disk; " +
  "keep source material in the item's references/ folder. Use add_video_reference to download a linked video. Downloads, questions and analysis alone leave the current cut untouched. " +
  "Planning requests can start without a brief or topic. Return ideas, an outline, concepts, selected changes or alternatives in resolve_feedback.planning and leave media alone. For production from a plan, pass feedbackId alongside film to compose and preserve shot IDs as scene IDs where possible. " +
  "Use compose for editable films. After command or patch use updated.revision. Save each take with save_variant before editing again; it defaults to your last compose revision. Compare matching clips. After a pick, restore or conflict, reread compose. To keep part of a take, recompose that range. " +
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
  FormatsToolkit,
  SkillToolkit,
  BriefToolkit,
  RenderToolkit,
  StyleCheckToolkit,
);

export const CutfacToolkit = Toolkit.merge(CutfacBoardToolkit, FeedbackToolkit);

/**
 * The workspace tools over stdio. Stdout carries the protocol, so logs go to stderr.
 * Needs the workspace, Stdio, and the platform services the core uses.
 */
export const makeMcpLayer = (options: { readonly feedback?: boolean } = {}) => {
  const tools =
    options.feedback === false
      ? McpServer.toolkit(CutfacBoardToolkit)
      : Layer.mergeAll(McpServer.toolkit(CutfacToolkit), FeedbackPrompt).pipe(
          Layer.provide(feedbackHandlers),
        );

  return tools.pipe(
    Layer.provide(
      Layer.mergeAll(
        overviewHandlers,
        learnHandlers,
        itemsHandlers,
        reviewHandlers,
        editsHandlers,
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
    // Provided last so it is built first: the stdio server starts taking requests once it is built.
    Layer.provide(SkillSync),
    Layer.provide(Layer.succeed(Logger.LogToStderr, true)),
  );
};

export const mcpLayer = makeMcpLayer();
