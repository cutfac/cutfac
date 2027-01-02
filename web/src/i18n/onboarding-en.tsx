import type { ReactNode } from "react";

import type { AgentSetup } from "../desktop.ts";

type FixState = Exclude<AgentSetup["state"], "ready">;

/** The first launch's copy, kept apart from the board's so neither file grows past reading. */
export const onboardingEn = {
  step: (current: number, total: number) => `Step ${current} of ${total}`,
  /** A `cutfac://new` link opened the app; its request opens on the board once setup is done. */
  linkWaiting: "A video request from a link is waiting. It opens once setup is done.",
  back: "Back",
  skipAll: "Skip setup",
  skipToEditor: "Skip to the editor",
  openingEditor: "Opening editor…",
  welcome: {
    title: "Welcome to Cutfac",
    /** One line each, broken where the sentences end rather than wherever the width runs out. */
    body: [
      "Make short videos by asking your agent.",
      "Point at any moment to change it, and try a few versions side by side.",
    ],
    start: "Get started",
    haveAccount: "Already have an account?",
    signIn: "Sign in",
    signedInAs: (email: string) => `Signed in as ${email}`,
    signedInToast: (email: string) => `Signed in as ${email}.`,
  },
  agent: {
    draftTitle: "What would you like to make?",
    draftBody: "You can write and copy your prompt now. Set up an agent to make the video here.",
    setup: "Set up an agent",
    later: "Set up later",
    title: "Get your agent ready",
    body: "Cutfac makes videos through Claude Code, Codex, OpenCode, or Antigravity on this Mac. One is enough.",
    checking: "Looking for agents on this Mac…",
    checkingOne: "Checking…",
    checkFailed: "Could not look for agents",
    tryAgain: "Try again",
    state: {
      missing: "Not on this Mac yet",
      outdated: (version: string | undefined) =>
        version === undefined ? "Needs an update" : `Version ${version} needs an update`,
      signedOut: "Installed. Sign in to use it.",
      ready: "Ready",
    },
    fix: {
      missing: "Install",
      outdated: "Update",
      signedOut: "Sign in",
    } satisfies Record<FixState, string>,
    fixing: {
      missing: "Installing…",
      outdated: "Updating…",
      signedOut: "Finish signing in in your browser…",
    } satisfies Record<FixState, string>,
    failed: "That didn't finish. You can run it in Terminal instead:",
    copied: "Copied. Paste it into Terminal, then come back.",
    checkAgain: "Check again",
    subscription: "OpenCode also offers free models. Available models depend on your account.",
    pick: "Choose which agent to use for your videos.",
    unavailable: "Antigravity isn’t ready. Set it up now or later, or choose another ready agent.",
    antigravity:
      "Cutfac saves your sources without sending them to another agent. To read them now or import templates, choose a different agent for that task.",
    picked: "Using this one",
    next: "Next",
  },
  connections: {
    title: "Use Cutfac from your agent's chat",
    body: "Choose the agents that can use Cutfac tools in any folder. Unchecked agents stay off.",
    loading: "Checking agent connections…",
    checkFailed: "Could not check agent connections",
    retry: "Try again",
    connectOn: (agent: string) => `Let ${agent} use Cutfac in any folder`,
    connected: "Connected",
    off: "Off",
    notConnected: "Not connected yet",
    notDetected: "Not detected",
    saving: "Saving connections…",
    save: "Save connections",
    saveFailed: "Could not save agent connections",
    choicesSaved: "Connection choices saved.",
    resultError: (agent: string, detail: string) => `${agent}: ${detail}`,
    continueWithout: "Continue without connecting",
    copyPrompt: "Copy prompt for your agent",
    copyPromptFor: (agent: string) => `Copy prompt for ${agent}`,
    promptCopied: (agent: string) => `Prompt for ${agent} copied. Paste it into ${agent}.`,
    promptUnavailable: "Turn on a detected agent to copy a prompt.",
    prompt: (args: { command: string; server: string; agent: string; label: string }) =>
      [
        `Connect Cutfac to ${args.label} only, so ${args.label} can use Cutfac's tools in any folder.`,
        `1. In a terminal, run: ${args.command} --agent ${args.agent}`,
        `2. Restart ${args.label}.`,
        `3. Check that ${args.server} is listed in ${args.label}'s MCP servers.`,
        "4. Call get_skill and workspace_overview first, then get_app_state.",
        "Leave my other agent connections and permission settings unchanged.",
      ].join("\n"),
    notice: (agents: string, settings: ReactNode) => (
      <>
        Cutfac tools are connected for {agents}. Change this in {settings}.
      </>
    ),
    settingsLink: "Settings > AI agents",
    dismissNotice: "Dismiss",
    dismissFailed: (detail: string) => `Could not dismiss the notice: ${detail}`,
  },
  access: {
    title: "Let your agent see and use your screen",
    body: "It records your screen for your videos, and uses your apps when you ask.",
    waiting: "Not listed? Add it with +.",
    turnOn: "Turn on",
    on: "On",
    link: "Turn on screen recording and app use",
    settingsTitle: "Mac permissions",
    skip: "Skip for now",
    next: "Next",
    /** Each permission: its name, what it lets the agent do, and what it lets the agent do. */
    screen: "Screen Recording",
    accessibility: "Accessibility",
    /** What macOS 27 and later call accessibility, which they widened. */
    deviceControl: "Device Control and Data Access",
  },
  ready: {
    title: "Start your first video",
    body: "Your videos and templates stay in this folder. You can set up an agent or change your brief later.",
    savedIn: "Saved in",
    failed: "Could not make the workspace. Try again.",
    retry: "Try again",
    defaultName: "My videos",
    start: "Start making",
    creating: "Setting up…",
  },
};

export type OnboardingMessages = typeof onboardingEn;
