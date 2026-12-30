import { isSome } from "effect/Option";
import * as Schema from "effect/Schema";
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type { AgentName } from "../src/core/schema.ts";
import type {
  AccountState,
  AppCommand,
  ApprovalPrompt,
  ControlShow,
  ControlPresence,
  CutfacDesktop,
  CutfacDevTools,
  CutfacUpdates,
  CutfacOnboarding,
  Dictation,
  NewVideoLink,
  Permission,
  UpdateNotice,
  UpdateStatus,
} from "../web/src/desktop.ts";
import {
  ACCESS_GRANTED_CHANNEL,
  ACCOUNT_GET_CHANNEL,
  ACCOUNT_SIGN_IN_CHANNEL,
  ACCOUNT_REFRESH_CHANNEL,
  ACCOUNT_SIGN_OUT_CHANNEL,
  ACCOUNT_CHANGE_CHANNEL,
  CONNECTIONS_CHANNEL,
  SET_CONNECTION_CHANNEL,
  CHOOSE_CONNECTIONS_CHANNEL,
  DISMISS_NOTICE_CHANNEL,
  EXTERNAL_ACCESS_CHANNEL,
  CLAUDE_ALLOW_PRESET_CHANNEL,
  SET_CLAUDE_ALLOW_PRESET_CHANNEL,
  SET_EXTERNAL_ACCESS_CHANNEL,
  REVOKE_EXTERNAL_CLIENT_CHANNEL,
  APPROVAL_REQUESTS_CHANNEL,
  REQUEST_APPROVALS_CHANNEL,
  RESPOND_APPROVAL_CHANNEL,
  CONTROL_STATE_CHANNEL,
  CONTROL_SHOW_CHANNEL,
  CONTROL_DELIVERED_CHANNEL,
  CONTROL_PRESENCE_CHANNEL,
  REQUEST_PRESENCE_CHANNEL,
  AGENTS_CHANNEL,
  APP_COMMAND_CHANNEL,
  APP_ICON_CHANNEL,
  ATTENTION_CHANNEL,
  AUTO_CORRECT_CHANNEL,
  CORRECT_DICTATION_CHANNEL,
  DICTATE_CHANNEL,
  REQUEST_MICROPHONE_CHANNEL,
  SET_AUTO_CORRECT_CHANNEL,
  CREATE_WORKSPACE_CHANNEL,
  START_WORKSPACE_CHANNEL,
  WORKSPACE_FOLDER_CHANNEL,
  DEV_BUILD_FLAG,
  DEV_FAKE_UPDATE_CHANNEL,
  DEV_OPEN_STEP_CHANNEL,
  DEV_RESET_FREE_COUNT_CHANNEL,
  DEV_RESTORE_CHANNEL,
  DEV_REVEAL_CHANNEL,
  DEV_SET_FAKES_CHANNEL,
  DEV_START_OVER_CHANNEL,
  DEV_STATE_CHANGED_CHANNEL,
  DEV_STATE_CHANNEL,
  DEV_TOOLS_FLAG,
  EDIT_COMMAND_CHANNEL,
  FOLLOW_UP_CHANNEL,
  FIX_AGENT_CHANNEL,
  FIX_OUTPUT_CHANNEL,
  PERMISSION_CHANNEL,
  DRAFT_CHANNEL,
  SAVE_DRAFT_CHANNEL,
  CLEAR_DRAFT_CHANNEL,
  SHARING_CHANNEL,
  SYSTEM_VERSION_CHANNEL,
  ASK_NOTIFICATIONS_CHANNEL,
  LICENSE_CHANGE_CHANNEL,
  LICENSE_KEY_REQUEST_CHANNEL,
  NEW_VIDEO_LINK_CHANNEL,
  NEW_VIDEO_LINK_WAITING_CHANNEL,
  OPEN_ACCESS_SETTINGS_CHANNEL,
  OPEN_DEV_PANEL_CHANNEL,
  OPEN_LICENSE_KEY_CHANNEL,
  OPEN_WORKSPACE_CHANNEL,
  NEW_WORKSPACE_CHANNEL,
  SWITCH_WORKSPACE_CHANNEL,
  LOAD_EDITORS_CHANNEL,
  SAVE_EDITORS_CHANNEL,
  WORKSPACES_CHANNEL,
  PICK_PATH_CHANNEL,
  QUITTING_CHANNEL,
  REVEAL_PATH_CHANNEL,
  SET_LICENSE_KEY_CHANNEL,
  SET_LOCALE_CHANNEL,
  SET_FOLLOW_UP_CHANNEL,
  LOCALE_CHANNEL,
  START_DRAG_CHANNEL,
  CANCEL_DOWNLOAD_CHANNEL,
  CHOOSE_DOWNLOAD_CHANNEL,
  DOWNLOAD_FILE_CHANNEL,
  REVEAL_DOWNLOAD_CHANNEL,
  UPDATE_NOTICE_CHANNEL,
  UPDATE_RESTART_CHANNEL,
  UPDATE_STATUS_CHANGED_CHANNEL,
  UPDATE_STATUS_CHANNEL,
  UPDATED_TO_CHANNEL,
  UPDATE_RENEW_CHANNEL,
  TAKE_NEW_VIDEO_LINK_CHANNEL,
} from "./ipc.ts";

const decodeAccount = Schema.decodeUnknownOption(
  Schema.Struct({
    signedIn: Schema.Boolean,
    user: Schema.NullOr(
      Schema.Struct({
        id: Schema.NonEmptyString,
        email: Schema.NonEmptyString,
        name: Schema.String,
        avatarUrl: Schema.NullOr(Schema.String),
        plan: Schema.Literals(["free", "pro"]),
      }),
    ),
    status: Schema.Literals(["signed-out", "signing-in", "signed-in", "refreshing"]),
    error: Schema.optionalKey(Schema.String),
  }),
  { onExcessProperty: "error" },
);

const invokeAccount = async (channel: string): Promise<AccountState> => {
  const state = decodeAccount(await ipcRenderer.invoke(channel));

  if (!isSome(state)) throw new Error("Invalid account state");

  return state.value;
};

const SYSTEM_NAMES: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "macOS",
  linux: "Linux",
  win32: "Windows",
};

/** Every command the menu may send, to check what arrives by name. */
const APP_COMMANDS: Record<AppCommand, true> = {
  palette: true,
  setup: true,
  newVideo: true,
  toggleSidebar: true,
  board: true,
  learn: true,
  templates: true,
};

const isAppCommand = (command: string): command is AppCommand =>
  Object.hasOwn(APP_COMMANDS, command);

/** Every agent the app runs, to check what a fix's output names by name. */
const AGENT_NAMES: Record<AgentName, true> = {
  claude: true,
  codex: true,
  opencode: true,
  antigravity: true,
};

const isAgentName = (agent: string): agent is AgentName => Object.hasOwn(AGENT_NAMES, agent);

const onboarding = {
  agents: () => ipcRenderer.invoke(AGENTS_CHANNEL),
  fixAgent: (agent) => ipcRenderer.invoke(FIX_AGENT_CHANNEL, agent),
  onFixOutput: (listener) => {
    const forward = (_event: IpcRendererEvent, agent: string, line: string) => {
      if (isAgentName(agent)) listener(agent, line);
    };

    ipcRenderer.on(FIX_OUTPUT_CHANNEL, forward);

    return () => {
      ipcRenderer.removeListener(FIX_OUTPUT_CHANNEL, forward);
    };
  },
  draft: () => ipcRenderer.invoke(DRAFT_CHANNEL),
  saveDraft: (draft) => ipcRenderer.invoke(SAVE_DRAFT_CHANNEL, draft),
  clearDraft: () => ipcRenderer.invoke(CLEAR_DRAFT_CHANNEL),
  sharing: () => ipcRenderer.invoke(SHARING_CHANNEL),
  systemVersion: () => ipcRenderer.invoke(SYSTEM_VERSION_CHANNEL),
  permission: (permission) => ipcRenderer.invoke(PERMISSION_CHANNEL, permission),
  askNotifications: (sample) => ipcRenderer.invoke(ASK_NOTIFICATIONS_CHANNEL, sample),
  openAccessSettings: (permission) => ipcRenderer.invoke(OPEN_ACCESS_SETTINGS_CHANNEL, permission),
  onAccessGranted: (listener) => {
    const forward = (_event: IpcRendererEvent, permission: Permission) => listener(permission);

    ipcRenderer.on(ACCESS_GRANTED_CHANNEL, forward);

    return () => {
      ipcRenderer.removeListener(ACCESS_GRANTED_CHANNEL, forward);
    };
  },
  appIcon: () => ipcRenderer.invoke(APP_ICON_CHANNEL),
  startWorkspace: (name, agent) => ipcRenderer.invoke(START_WORKSPACE_CHANNEL, { name, agent }),
  workspaceFolder: (name) => ipcRenderer.invoke(WORKSPACE_FOLDER_CHANNEL, name),
  skipSetup: (name) => ipcRenderer.invoke(CREATE_WORKSPACE_CHANNEL, { name, skipSetup: true }),
  createWorkspace: (name, agent) => ipcRenderer.invoke(CREATE_WORKSPACE_CHANNEL, { name, agent }),
} satisfies CutfacOnboarding;

const updates = {
  status: () => ipcRenderer.invoke(UPDATE_STATUS_CHANNEL),
  onStatus: (listener) => {
    const forward = (_event: IpcRendererEvent, status: UpdateStatus) => listener(status);

    ipcRenderer.on(UPDATE_STATUS_CHANGED_CHANNEL, forward);

    return () => {
      ipcRenderer.removeListener(UPDATE_STATUS_CHANGED_CHANNEL, forward);
    };
  },
  onNotice: (listener) => {
    const forward = (_event: IpcRendererEvent, notice: UpdateNotice) => listener(notice);

    ipcRenderer.on(UPDATE_NOTICE_CHANNEL, forward);

    return () => {
      ipcRenderer.removeListener(UPDATE_NOTICE_CHANNEL, forward);
    };
  },
  restart: () => ipcRenderer.invoke(UPDATE_RESTART_CHANNEL),
  renew: () => ipcRenderer.invoke(UPDATE_RENEW_CHANNEL),
  updatedTo: () => ipcRenderer.invoke(UPDATED_TO_CHANNEL),
} satisfies CutfacUpdates;

/** The Dev Panel's tools; the dev build passes the flag to that window alone. */
const dev = {
  state: () => ipcRenderer.invoke(DEV_STATE_CHANNEL),
  setFakes: (fakes) => ipcRenderer.invoke(DEV_SET_FAKES_CHANNEL, fakes),
  onStateChange: (listener) => {
    const forward = () => listener();

    ipcRenderer.on(DEV_STATE_CHANGED_CHANNEL, forward);

    return () => {
      ipcRenderer.removeListener(DEV_STATE_CHANGED_CHANNEL, forward);
    };
  },
  startOver: () => ipcRenderer.invoke(DEV_START_OVER_CHANNEL),
  restore: () => ipcRenderer.invoke(DEV_RESTORE_CHANNEL),
  openStep: (step) => ipcRenderer.invoke(DEV_OPEN_STEP_CHANNEL, step),
  reveal: (target) => ipcRenderer.invoke(DEV_REVEAL_CHANNEL, target),
  fakeUpdate: (update) => ipcRenderer.invoke(DEV_FAKE_UPDATE_CHANNEL, update),
  resetFreeCount: () => ipcRenderer.invoke(DEV_RESET_FREE_COUNT_CHANNEL),
} satisfies CutfacDevTools;

const dictation = {
  requestMicrophone: () => ipcRenderer.invoke(REQUEST_MICROPHONE_CHANNEL),
  transcribe: (audio, locale) => ipcRenderer.invoke(DICTATE_CHANNEL, { audio, locale }),
  correct: (text, agent) => ipcRenderer.invoke(CORRECT_DICTATION_CHANNEL, { text, agent }),
  autoCorrect: () => ipcRenderer.invoke(AUTO_CORRECT_CHANNEL),
  setAutoCorrect: (enabled) => ipcRenderer.invoke(SET_AUTO_CORRECT_CHANNEL, enabled),
} satisfies Dictation;

// The sandbox cannot load the Node modules used by core/externalAccess for persistence.
const promptText = (limit: number) =>
  Schema.String.check(
    Schema.isPattern(/^[^\p{Cc}\p{Cs}]+$/u),
    Schema.isMaxLength(limit),
    Schema.isPattern(/\S/),
  );

const readPrompts = Schema.decodeOption(
  Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isUUID(4)),
      clientKey: promptText(160),
      label: promptText(128),
      version: Schema.optionalKey(promptText(128)),
      operation: Schema.Literals([
        "state",
        "show",
        "presence",
        "list_workspaces",
        "switch_workspace",
      ]),
    }),
  ),
  { onExcessProperty: "error" },
);

const bridge = {
  headless: {
    connections: () => ipcRenderer.invoke(CONNECTIONS_CHANNEL),
    setConnection: (agent, enabled) =>
      ipcRenderer.invoke(SET_CONNECTION_CHANNEL, { agent, enabled }),
    chooseConnections: (choices) => ipcRenderer.invoke(CHOOSE_CONNECTIONS_CHANNEL, choices),
    dismissNotice: () => ipcRenderer.invoke(DISMISS_NOTICE_CHANNEL),
    externalAccess: () => ipcRenderer.invoke(EXTERNAL_ACCESS_CHANNEL),
    claudeAllowPreset: () => ipcRenderer.invoke(CLAUDE_ALLOW_PRESET_CHANNEL),
    setClaudeAllowPreset: (enabled: boolean) =>
      ipcRenderer.invoke(SET_CLAUDE_ALLOW_PRESET_CHANNEL, enabled),
    setExternalAccess: (enabled) => ipcRenderer.invoke(SET_EXTERNAL_ACCESS_CHANNEL, enabled),
    revokeExternalClient: (key) => ipcRenderer.invoke(REVOKE_EXTERNAL_CLIENT_CHANNEL, key),
    onApprovalRequests: (listener) => {
      const forward = (_event: IpcRendererEvent, prompts: readonly ApprovalPrompt[]) => {
        const decoded = readPrompts(prompts);

        if (isSome(decoded)) listener(decoded.value);
      };

      ipcRenderer.on(APPROVAL_REQUESTS_CHANNEL, forward);
      ipcRenderer.send(REQUEST_APPROVALS_CHANNEL);

      return () => {
        ipcRenderer.removeListener(APPROVAL_REQUESTS_CHANNEL, forward);
      };
    },
    respondApproval: (decision) => ipcRenderer.invoke(RESPOND_APPROVAL_CHANNEL, decision),
    reportState: (state) => ipcRenderer.send(CONTROL_STATE_CHANNEL, state),
    onShow: (listener) => {
      const forward = (_event: IpcRendererEvent, show: ControlShow, token: string) => {
        listener(show);
        ipcRenderer.send(CONTROL_DELIVERED_CHANNEL, token);
      };

      ipcRenderer.on(CONTROL_SHOW_CHANNEL, forward);

      return () => {
        ipcRenderer.removeListener(CONTROL_SHOW_CHANNEL, forward);
      };
    },
    onPresence: (listener) => {
      const forward = (_event: IpcRendererEvent, records: readonly ControlPresence[]) =>
        listener(records);

      ipcRenderer.on(CONTROL_PRESENCE_CHANNEL, forward);
      ipcRenderer.send(REQUEST_PRESENCE_CHANNEL);

      return () => {
        ipcRenderer.removeListener(CONTROL_PRESENCE_CHANNEL, forward);
      };
    },
  },
  ...(process.platform === "darwin" && { dictation }),
  openWorkspace: (): Promise<boolean> => ipcRenderer.invoke(OPEN_WORKSPACE_CHANNEL),
  workspaces: () => ipcRenderer.invoke(WORKSPACES_CHANNEL),
  loadEditors: (workspace) => ipcRenderer.invoke(LOAD_EDITORS_CHANNEL, workspace),
  saveEditors: (workspace, data) => ipcRenderer.invoke(SAVE_EDITORS_CHANNEL, { workspace, data }),
  switchWorkspace: (name) => ipcRenderer.invoke(SWITCH_WORKSPACE_CHANNEL, name),
  newWorkspace: (name) => ipcRenderer.invoke(NEW_WORKSPACE_CHANNEL, name),
  revealPath: (target: string): Promise<void> => ipcRenderer.invoke(REVEAL_PATH_CHANNEL, target),
  pickPath: (): Promise<string | undefined> => ipcRenderer.invoke(PICK_PATH_CHANNEL),
  startDrag: (target) => ipcRenderer.send(START_DRAG_CHANNEL, target),
  chooseDownload: (name) => ipcRenderer.invoke(CHOOSE_DOWNLOAD_CHANNEL, name),
  downloadFile: (path, token) => ipcRenderer.invoke(DOWNLOAD_FILE_CHANNEL, { path, token }),
  cancelDownload: (token) => ipcRenderer.invoke(CANCEL_DOWNLOAD_CHANNEL, token),
  revealDownload: (token) => ipcRenderer.invoke(REVEAL_DOWNLOAD_CHANNEL, token),
  locale: () => ipcRenderer.sendSync(LOCALE_CHANNEL),
  setLocale: (locale) => ipcRenderer.send(SET_LOCALE_CHANNEL, locale),
  followUp: () => ipcRenderer.sendSync(FOLLOW_UP_CHANNEL),
  setFollowUp: (mode) => ipcRenderer.invoke(SET_FOLLOW_UP_CHANNEL, mode),
  setAttention: (attention) => ipcRenderer.send(ATTENTION_CHANNEL, attention),
  onEditCommand: (listener) => {
    // Only the main process sends on this channel, but check what arrives all the same.
    const forward = (_event: IpcRendererEvent, command: string) => {
      if (command === "undo" || command === "redo") listener(command);
    };

    ipcRenderer.on(EDIT_COMMAND_CHANNEL, forward);

    return () => {
      ipcRenderer.removeListener(EDIT_COMMAND_CHANNEL, forward);
    };
  },
  onAppCommand: (listener) => {
    const forward = (_event: IpcRendererEvent, command: string) => {
      if (isAppCommand(command)) listener(command);
    };

    ipcRenderer.on(APP_COMMAND_CHANNEL, forward);

    return () => {
      ipcRenderer.removeListener(APP_COMMAND_CHANNEL, forward);
    };
  },
  onNewVideoLink: (listener) => {
    const take = () => {
      void ipcRenderer
        .invoke(TAKE_NEW_VIDEO_LINK_CHANNEL)
        .then((link: NewVideoLink | undefined) => link !== undefined && listener(link));
    };

    ipcRenderer.on(NEW_VIDEO_LINK_CHANNEL, take);
    // The link may have come before the board was up to hear of it.
    take();

    return () => {
      ipcRenderer.removeListener(NEW_VIDEO_LINK_CHANNEL, take);
    };
  },
  onNewVideoLinkWaiting: (listener) => {
    const ask = () => {
      void ipcRenderer.invoke(NEW_VIDEO_LINK_WAITING_CHANNEL).then(listener);
    };

    ipcRenderer.on(NEW_VIDEO_LINK_CHANNEL, ask);
    ask();

    return () => {
      ipcRenderer.removeListener(NEW_VIDEO_LINK_CHANNEL, ask);
    };
  },
  account: {
    get: () => invokeAccount(ACCOUNT_GET_CHANNEL),
    signIn: () => invokeAccount(ACCOUNT_SIGN_IN_CHANNEL),
    refresh: () => invokeAccount(ACCOUNT_REFRESH_CHANNEL),
    signOut: () => invokeAccount(ACCOUNT_SIGN_OUT_CHANNEL),
    onChange: (listener) => {
      const forward = (_event: IpcRendererEvent, raw: AccountState) => {
        const state = decodeAccount(raw);

        if (isSome(state)) listener(state.value);
      };

      ipcRenderer.on(ACCOUNT_CHANGE_CHANNEL, forward);

      return () => {
        ipcRenderer.removeListener(ACCOUNT_CHANGE_CHANNEL, forward);
      };
    },
  },
  setLicenseKey: (key) => ipcRenderer.invoke(SET_LICENSE_KEY_CHANNEL, key),
  onQuitting: (listener) => {
    const forward = () => listener();

    ipcRenderer.on(QUITTING_CHANNEL, forward);

    return () => {
      ipcRenderer.removeListener(QUITTING_CHANNEL, forward);
    };
  },
  onLicenseChange: (listener) => {
    const forward = () => listener();

    ipcRenderer.on(LICENSE_CHANGE_CHANNEL, forward);

    return () => {
      ipcRenderer.removeListener(LICENSE_CHANGE_CHANNEL, forward);
    };
  },
  requestLicenseKey: () => ipcRenderer.send(OPEN_LICENSE_KEY_CHANNEL),
  onLicenseKeyRequest: (listener) => {
    const forward = (_event: IpcRendererEvent, saved: boolean) => listener(saved === true);

    ipcRenderer.on(LICENSE_KEY_REQUEST_CHANNEL, forward);

    return () => {
      ipcRenderer.removeListener(LICENSE_KEY_REQUEST_CHANNEL, forward);
    };
  },
  onboarding,
  updates,
  ...(process.argv.includes(DEV_TOOLS_FLAG) && { dev }),
  ...(process.argv.includes(DEV_BUILD_FLAG) && {
    openDevPanel: () => ipcRenderer.send(OPEN_DEV_PANEL_CHANNEL),
  }),
  platform: `${SYSTEM_NAMES[process.platform] ?? process.platform} ${process.getSystemVersion()}`,
} satisfies CutfacDesktop;

contextBridge.exposeInMainWorld("cutfacDesktop", bridge);
