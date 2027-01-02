import type { AgentChoice } from "../api.ts";
import type { Link } from "./link.ts";

export const settingsEn = {
  setup: {
    title: "Settings",
    description: "Which agents make your videos, what they may do, and where the files live.",
    agents: {
      claude: "Claude Code",
      codex: "Codex",
      opencode: "OpenCode",
      antigravity: "Antigravity",
      queue: "Copy-paste queue",
    } satisfies Record<AgentChoice, string>,
    connectTitle: "AI agents",
    claudeAllowPreset: {
      title: "Let Claude Code use Cutfac tools without asking",
      description:
        "This is optional and separate from connecting. Only the rule below changes in permissions.allow.",
      file: "File",
      rule: "Rule",
      allow: "Allow automatically",
      remove: "Remove",
      error: (detail: string) => `Could not update Claude Code permissions: ${detail}`,
    },
    externalAccess: {
      title: "Allow external agents",
      descriptionOn: "Connected or approved local agents can read and edit your open workspace.",
      descriptionOff: "Off. External agents cannot connect to Cutfac while this is off.",
      toggleLabel: "Allow external agents to connect to Cutfac",
      error: (detail: string) => `Could not update external access: ${detail}`,
      approvedTitle: "Approved external clients",
      approvedEmpty: "No external clients approved yet.",
      sourcePreapproved: "Connected through Cutfac",
      sourceUser: "Approved on this board",
      revoke: "Revoke",
      revokeClient: (label: string) => `Revoke ${label}`,
      revokeError: (label: string, detail: string) => `Could not revoke ${label}: ${detail}`,
    },
    connectBody:
      "Work you start from the board runs your agent with Cutfac's tools, connected or not. Connect it to use Cutfac from your agent's own chat too.",
    connectBodyHeadless:
      "Choose the agents that can use Cutfac from their own chat in any folder. Changes apply right away; restart a running agent to use them there.",
    agentsError: "Could not check for installed agents",
    followUp: {
      title: "Chat",
      label: "Follow-up behavior",
      steer: "Steer",
      queue: "Queue",
      description: {
        steer: (key: string) =>
          `While the agent works, Enter sends a message right away. ${key} queues it for the next turn. OpenCode and Antigravity always queue.`,
        queue: (key: string) =>
          `While the agent works, Enter queues a message for the next turn. ${key} sends it right away. OpenCode and Antigravity always queue.`,
      },
    },
    dictation: {
      title: "Dictation",
      correct: "Automatically correct dictation with AI",
      description:
        "Audio stays on this Mac. With Claude Code or Codex selected, only the new transcript goes to that agent for correction. This may count toward your usage. OpenCode and Antigravity skip automatic correction.",
    },
    workspaceTitle: "Your workspace",
    workspaceBody:
      "Everything Cutfac makes is a plain file in this folder. You can back it up or put it in git.",
    name: "Name",
    folder: "Folder",
    defaultAgent: "Default agent",
    showFolder: "Show folder",
    connectFailed: (agent: string) => `Could not connect ${agent}`,
    agentReady: "Connected. Its own chat can use Cutfac's tools too.",
    agentFound: "Found on this computer. Connect it to use Cutfac from its own chat too.",
    agentMissing: "Not installed on this computer.",
    connectedBadge: "Connected",
    connecting: "Connecting…",
    connect: "Connect",
    notInstalled: "Not installed",
    connectionDetected: "Detected on this Mac, not connected yet.",
    connectionConnected: "Connected. This agent can use Cutfac in any folder.",
    connectionOff: "Off. Cutfac won't reconnect it automatically.",
    connectionNotDetected: "Not detected on this Mac.",
    connectionToggle: (agent: string) => `Let ${agent} use Cutfac from its own chat`,
    connectionError: (agent: string, detail: string) =>
      `Could not change ${agent}'s connection: ${detail}`,
    agentOutdated: (agent: string, version: string, minimum: string) =>
      `You have ${agent} ${version}. Cutfac supports ${minimum} or later.`,
    agentUpdateAvailable: (agent: string, version: string, latest: string) =>
      `${agent} ${latest} is available (you have ${version}).`,
    dismissUpdate: (agent: string) => `Dismiss ${agent} update notice`,
    updateFailed: "Couldn't verify the update. Try this in Terminal.",
    agentUpdated: (agent: string, version: string) => `${agent} ${version} is ready.`,
  },
  account: {
    dialogTitle: "Account & license",
    title: "Cutfac account",
    description: "Sign in with a Pro account to unlock Pro automatically on this Mac.",
    signInGoogle: "Sign in with Google",
    signingIn: "Waiting for browser… Click to open again",
    errors: {
      invalid_code: "Sign-in link expired or wasn't valid. Try signing in again.",
      storage_unavailable: "Couldn't access secure storage on this Mac. Try again.",
      browser_failed: "Couldn't open your browser to sign in. Try again.",
      request_failed: "Couldn't check your account. Try again.",
    },
    refresh: "Refresh",
    refreshing: "Refreshing…",
    signOut: "Sign out",
    planPro: "Pro",
    planFree: "Free",
    licenseSection: "License key",
    haveLicenseKey: "Have a license key?",
  },
  license: {
    title: "License key",
    description: (portal: Link) => (
      <>
        Enter your Pro or one-time license key to make unlimited videos. Find your key or manage
        your subscription in the {portal("Polar customer portal")}.
      </>
    ),
    label: "License key",
    placeholder: "Paste your license key",
    replace: "A valid new key replaces the one saved on this Mac.",
    unchanged: "The new key didn't unlock Cutfac. Your current license is still active.",
    invalid: "That key isn't valid. Copy it again from the Polar customer portal.",
    checking: "Checking…",
    save: "Save",
    granted: "License key saved.",
    ended: "License key saved, but its plan has ended, so you're on the free version.",
    full: "License key saved, but it's already on as many Macs as it allows. On a Mac you no longer use, choose Cutfac › Deactivate This Mac; this Mac unlocks the next time you come back to it.",
    unavailable: "License key saved. Couldn't reach cutfac.com to confirm it yet.",
  },
  /**
   * Which Cutfac this is: the desktop app's free version, which makes a few videos with every
   * feature open, or the open-source version.
   */
  plan: {
    freeTitle: "Free version",
    used: (used: number, limit: number) => `${used} of ${limit} videos used`,
    upgrade: "View pricing",
    enterKey: "Sign in or enter a license key",
    manageAccount: "Manage account",
    accountCue: "Account",
    manage: "Manage",
    proBadge: "Pro",
    openSource: "Open-source version",
    getDesktop: "Get the desktop app",
    limitReached:
      "You've reached the free video limit on this Mac. You can still edit your Cutfac videos. Enter a license key to make more or edit videos created outside Cutfac.",
  },
};

export type SettingsMessages = typeof settingsEn;
