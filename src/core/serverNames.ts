import { slugify } from "./fileName.ts";

export const SERVER_NAME = "cutfac";

/** What agents knew the server as before Content Factory was renamed to Cutfac. */
export const LEGACY_SERVER_NAME = "content-factory";

/** Codex keeps MCP servers in one user config, so each workspace registers under its own name. */
export const codexServerName = (workspaceName: string) =>
  `${SERVER_NAME}-${slugify(workspaceName) || "workspace"}`;

/** A name Cutfac may have registered a workspace under in Codex's config: never a bare prefix. */
export const isCodexEntryName = (name: string) =>
  [SERVER_NAME, LEGACY_SERVER_NAME].some(
    (ours) => name.startsWith(`${ours}-`) && name.length > ours.length + 1,
  );
