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
