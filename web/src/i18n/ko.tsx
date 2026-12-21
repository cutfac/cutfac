import { adoptKo } from "./adopt-ko.ts";
import { approvalKo } from "./approval-ko.tsx";
import { boardKo } from "./board-ko.tsx";
import { canvasBarKo } from "./canvas-bar-ko.ts";
import { canvasChangeKo } from "./canvas-change-ko.ts";
import { canvasCommandsKo } from "./canvas-commands-ko.ts";
import { canvasFiguresKo } from "./canvas-figures-ko.ts";
import { canvasKo } from "./canvas-ko.ts";
import { canvasSelectKo } from "./canvas-select-ko.ts";
import { canvasToolsKo } from "./canvas-tools-ko.ts";
import { chatKo } from "./chat-ko.tsx";
import { composerKo } from "./composer-ko.tsx";
import { creativeKo } from "./creative-ko.ts";
import { editorKo } from "./editor-ko.tsx";
import type { Messages } from "./en.tsx";
import { galleryKo } from "./gallery-ko.tsx";
import { libraryKo } from "./library-ko.tsx";
import { mcpKo } from "./mcp-ko.tsx";
import { onboardingKo } from "./onboarding-ko.tsx";
import { permissionsKo } from "./permissions-ko.tsx";
import { renderKo } from "./render-ko.tsx";
import { reportsKo } from "./reports-ko.tsx";
import { settingsKo } from "./settings-ko.tsx";
import { shellKo } from "./shell-ko.tsx";
import { startKo } from "./start-ko.tsx";
import { stripKo } from "./strip-ko.ts";
import { trustKo } from "./trust-ko.tsx";
import { workspacesKo } from "./workspaces-ko.tsx";

/** Korean copy, in the polite 해요체 the rest of the product uses. */
export const ko: Messages = {
  ...shellKo,
  ...boardKo,
  ...libraryKo,
  ...settingsKo,
  ...editorKo,
  ...chatKo,
  creative: creativeKo,
  canvas: canvasKo,
  canvasFigures: canvasFiguresKo,
  canvasBar: canvasBarKo,
  canvasTools: canvasToolsKo,
  canvasCommands: canvasCommandsKo,
  canvasSelect: canvasSelectKo,
  canvasChange: canvasChangeKo,
  strip: stripKo,
  ...composerKo,
  onboarding: onboardingKo,
  start: startKo,
  trust: trustKo,
  reports: reportsKo,
  workspaces: workspacesKo,
  mcp: mcpKo,
  permissions: permissionsKo,
  gallery: galleryKo,
  render: renderKo,
  approval: approvalKo,
  adopt: adoptKo,
};
