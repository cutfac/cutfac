import { SERVER_NAME } from "./serverNames.ts";

/** Claude Code's `--allowedTools` entry for every tool this server offers. */
export const CLAUDE_MCP_TOOLS = `mcp__${SERVER_NAME}`;

/** Claude Code's name for one of this server's tools. */
export const claudeMcpTool = (name: string) => `${CLAUDE_MCP_TOOLS}__${name}`;

/** The MCP tools that only read the workspace: all an agent may call before the user allows more. */
export const MCP_READ_TOOLS = [
  "workspace_overview",
  "list_items",
  "get_item",
  "get_planning",
  "preview_variant_merge",
  "verify_item",
  "list_open_feedback",
  "list_formats",
  "get_format",
  "check_format",
  "get_skill",
] as const;

/** The MCP tools that write to the workspace or reach the network. */
export const MCP_WRITE_TOOLS = [
  "learn",
  "update_brief",
  "create_item",
  "update_item",
  "add_video_reference",
  "import_local_media",
  "update_planning",
  "create_film_row",
  "undo_item",
  "redo_item",
  "review_media",
  "check_style_frames",
  "compose",
  "render",
  "resolve_feedback",
  "save_variant",
  "pick_variant",
  "merge_variant",
  "restore_edit",
  "save_format",
  "send_feedback_to_cutfac",
] as const;

/**
 * The MCP tools that send what the user has to see and agree to first. A run from the board asks
 * the board for them each time; an import, which runs with no one to ask, declines them.
 */
export const MCP_USER_ONLY_TOOLS = ["send_feedback_to_cutfac"] as const satisfies ReadonlyArray<
  (typeof MCP_WRITE_TOOLS)[number]
>;

export const MCP_APP_READ_TOOLS = ["get_app_state", "list_workspaces"] as const;

export const MCP_APP_WRITE_TOOLS = ["show", "switch_workspace"] as const;
