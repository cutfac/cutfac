# Onboarding

## Current Blood port

This checkout is a Blood 0.0.22 port in progress, not parity with the pre-port product. Build/run steps and
snapshot caveats are in [`README.md` Quick start](../README.md#quick-start); use fresh workspaces or copies only.
Package membership can vary; see [`packages/cli`](../packages/cli/) and [`packages/ui`](../packages/ui/).

At snapshot `009339e7d4`, onboarding is the CLI (`init`) rather than the pre-port in-app wizard. `init` creates a
workspace scaffold (`cutfac.yaml`, `brief.md`, `about.md`, `items/`, `formats/`, `learned/`). The default workspace
name is `cutfac` and the default agent is `claude` (stored in `cutfac.yaml`). Without `--no-connect` it overwrites
agent config files (`.mcp.json`, `opencode.json`, `.agents/mcp_config.json`); `--no-connect` skips writing them and
prints how to connect an agent later. On an existing workspace it reports that it exists instead of recreating the
scaffold.

Workspace compatibility is not proven: files may be changed, truncated, or fail to round-trip, and paths or runtime
guards may differ from the pre-port app. Keep protected copies/backups and use only disposable workspaces or copies.

## Pre-port reference contract (680c47787e)

Historical pre-port contract preserved for porting; not this port's behavior. Paths and implementation notes below
refer only to the `680c47787e` tree.

The first launch of the Mac app takes someone from a fresh install to a board that is ready for
their first video, in a few steps inside the app's own window.

## Going straight to the editor

Choose **Skip to the editor** under Get started or **Skip setup** beside the language menu on
any later setup step. Cutfac opens **New video** in the workspace it has already prepared or
creates one in the default library. It remembers the editor on relaunch. This shortcut leaves
unfinished answers and sharing choices behind, skips the sample offer and leaves external agent
connections alone. It creates no video until the first request.

You can add footage, write a request and copy the prompt right away. To generate a video inside
Cutfac you need Claude Code, Codex, OpenCode or Antigravity ready to run. When none is installed,
**Set up an agent** in the chat opens the same setup controls without losing the draft. The brief
and the template are optional.

## What it replaced

- With no saved workspace, the app opened the system folder dialog before any window, and
  cancelling it quit the app.
- Once a folder was picked, the board opened on Setup, which listed the agents with a Connect
  button; one that was missing got a badge and no way forward.
- A new workspace had no templates, and nothing asked for one. The user had to find the Templates
  view and a link on their own.

## Steps

The guided path saves the current step and answers across launches. Welcome has a language picker
under the two ways to start. The following steps keep the language menu in the top-right corner.

| Step            | Shows                                                           | Continue with                 |
| --------------- | --------------------------------------------------------------- | ----------------------------- |
| 1. Welcome      | A short introduction to Cutfac                                  | Get started                   |
| 2. Agent        | Claude Code, Codex, OpenCode and Antigravity with setup actions | Next or Set up later          |
| 3. What to make | Purpose, website, folder, platforms and additional details      | Next or Skip on each question |
| 4. Permissions  | Screen Recording and Accessibility, with Turn on for each       | Next or Skip for now          |
| 5. Ready        | The workspace location and separate optional sharing choices    | Start making                  |

### Before the workspace

Steps 1 to 5 run in the app window and need no existing workspace or server. In the pre-port
Electron app (`680c47787e`), Electron served the built board on its own `cutfac://` scheme, which
kept storage and fetch as a web origin does, and answered those steps itself over the preload
bridge. Agent detection ran as a CLI command that needs no workspace, so the server and Electron
shared one implementation.
The app keeps the answers in its settings, where they last through the relaunch screen recording
asks for. When step 3 ends, while permissions and sharing choices are still unanswered, the app
makes the workspace and starts its server in the background without showing it: it saves the
brief and learns each source not learned yet into `about.md`, unless the brief was skipped with no
sources, which bypasses learning and reading. It starts a learn run only when a supported ready
agent (not Antigravity) is available, some learned material is still unread, and no reading is
already underway; in that run the agent reads what `about.md` lists and writes it in, and nothing
else.
If Antigravity is the selected agent, sources are still learned into `about.md` but stay unread;
Cutfac doesn't switch to another provider for the reading.
Answering again, or reopening the app, adds only what is new: a source learned already isn't
learned again, and a reading under way isn't started twice. Step 5 waits for that, making the
workspace then if the app reopened since, and opens the board on the same server; the board saves
only what to share, and forgets the answers. A browser has no steps before the workspace, so it
asks what to make on Start and offers the same shortcut to New video. Skipped questions leave
existing brief fields intact. Skipping every question creates no empty brief. The last answer
records an explicit skip so that a missing draft after a restart still leads back to the questions.

### Where workspaces are kept

The app has one folder of its own, `~/Movies/Cutfac` (`Cutfac Dev` for the dev build), and every
workspace it makes is a folder in its `workspaces`, named for the workspace. The first launch names
it for the website's address, or "My videos", and makes it before Ready, so nothing asks for a name
or a place then; the next free name follows if one is taken. The switcher at the top of the sidebar
lists the workspaces there and makes a new one from a name, and Open a folder still opens one
anywhere else, such as a project folder.

Movies is where macOS's video apps keep their libraries: Final Cut Pro, iMovie, CapCut and
Camtasia. iCloud's Desktop and Documents sync doesn't move it, so large media isn't uploaded or
evicted from the Mac while an agent reads it, and macOS doesn't ask before an app reads it, as it
does for Desktop, Documents and Downloads. The folder's own top level is left for what every
workspace will share.

### Agent

The guided path checks for an agent before creating a workspace. If the check fails, the user can
retry it or continue and set up an agent in the editor.

- Installation and version come from the CLI on `PATH`. Cutfac also checks `~/.opencode/bin` for
  OpenCode and `~/.local/bin` for Antigravity.
- signed in: `claude auth status --json` (`loggedIn`), `codex login status` and
  `agy login --status`, none of which calls a model or starts a sign-in; a non-empty
  `GEMINI_API_KEY` in the environment counts as Antigravity signed in. For OpenCode,
  `opencode models --standalone` must list a model. Free models can work without a provider
  login.

Fixing is a button, not a command to copy, since the people Cutfac is for find a terminal
uncomfortable:

- Install runs the agent's official installer and shows its progress.
- Sign in runs `claude auth login` or `codex login`, which opens the browser, or `agy login`;
  Antigravity's status check runs passively and never starts OAuth on its own. The step checks
  again on its own and turns ready when the sign-in lands.
- Update runs the agent's own update command.
- When one of them fails, the step shows the command to run in a terminal, with Copy and Check
  again.

When no agent is installed, Claude Code appears first. With several agents ready, the user
chooses one. OpenCode can offer free models. Use `opencode auth login` in a terminal to
select a provider and add credentials. Antigravity can edit videos from the board, but Cutfac
doesn't use it for template imports or the onboarding reading. When Antigravity is selected,
Cutfac doesn't silently switch providers: onboarding sources stay unread, and template imports
or reading need a supported provider the user picks explicitly.

Connecting needs the workspace: Claude Code reads the workspace's `.mcp.json`, and Codex gets a
server entry per workspace. OpenCode uses `opencode mcp add` in the workspace for terminal
sessions. New standalone Antigravity connections go in the workspace's `.agents/mcp_config.json`,
not global config. Board runs pass Cutfac's server to Antigravity directly per run with
`--no-feedback` and run ownership, and check for unsafe Cutfac registrations; Antigravity also
loads its own servers, plugins, skills, hooks and permission rules, so Cutfac doesn't isolate it
or promise a sandbox. Step 2 only checks. In the desktop app only, once a workspace opens, the
board automatically connects installed, recent-enough agents that are not already connected, even
signed-out ones, but only when no agent is already connected and setup has not been persisted as
deferred. Choosing "Set up later" in the agent step lets the guided flow continue and does not
block that automatic connection, while "Skip setup" on a later step or "Skip to the editor"
persists the deferral and skips it.

### Permissions

The agents Cutfac runs act under its permissions: macOS holds what they do to the app that started
them. The step asks for the two they use from the first video on, each with Turn on:

- **Screen Recording**, so they can record the user's screen and apps as footage.
- **Accessibility**, so they can click and type in other apps when the user asks, as Claude Code's
  and Codex's computer use do. macOS 27 calls it Device Control and Data Access and widens it, and
  the step names it so there.

Both are granted in a list in System Settings, the way most apps ask:

1. Turn on opens the permission's list (`x-apple.systempreferences:` with `Privacy_ScreenCapture`
   or `Privacy_Accessibility`, under `com.apple.settings.PrivacySecurity.extension` from macOS 13
   and `com.apple.preference.security` before it) and asks macOS for the permission:
   `isTrustedAccessibilityClient(true)` for accessibility, and reading the screens once
   (`desktopCapturer.getSources`) for screen recording, which Electron has no call to ask for.
   Where macOS answers with its own dialog, that also puts the app in the list, switched off.
   macOS 27.0 shows none for screen recording, so the row says to add the app with + when it
   isn't listed. Nothing of Cutfac's sits over System Settings.
2. While System Settings is open the app checks every second, for up to ten minutes, and comes
   back to the front once the permission is on. The board also checks again whenever its window
   gets the focus.
3. Accessibility shows as soon as it is on (`isTrustedAccessibilityClient`). macOS reads screen
   recording once per process (`getMediaAccessStatus`), so that grant shows only after the app
   reopens. macOS offers that itself once it is on, and the app opens again on this step, with the
   answers from step 3 kept, and finds it then.

Once both are on, the step moves on by itself. It can be skipped; macOS then asks the first time an
agent needs either, the empty board offers to turn them on in one row, and Settings lists both
with whether each is on.

Cutfac doesn't ask for Full Disk Access, which would let every agent read the user's mail and
messages too: reading Desktop, Documents, Downloads and the like, macOS asks once per folder the
first time an agent reaches one, and remembers the answer. Notifications are offered on the empty
board, before the first video, since they help once an agent works: macOS asks on the app's first notification and
Electron has no other way to ask, so Turn on puts up a sample one. A dev build signs differently
from the release, so it gets its own entry in each list.

### What to make

A template is the folder that lets an agent make one kind of video the same way every time: the
spec, the skills, the render code and the choices (see `templates.md`). People don't write one, and
don't need the word. They say what they want to make and point at what they like, and the agent
writes the template from that. So step 3 asks, a part at a time and in this order, for:

- **Purpose**: promoting the user's own product or service, information and tips, a personal
  brand, or their own words.
- **Their material**, optional: a website, or local folders to read from (a brand kit, past
  videos, a product folder). A website and a folder are each a part of their own, so each screen
  asks for one thing; the browser, which can't pick a folder, asks for the website alone. The
  website part takes one site in a single field and the folder part one folder, as most people have
  one of each to point at; more can be added later from the Brief page. Start
  learns each one into the workspace with the Learn the board already has, into `about.md`, so every
  later run reads it too. A folder is read where it is, not copied.
- **Platforms**: TikTok, YouTube Shorts, Instagram Reels, any of them, each with its logo, or Other
  for somewhere the list doesn't name, which the next part lets the user say. They set the aspect
  ratios and lengths.
- **Anything else** gives the user room for details. If they choose to describe their own purpose
  and leave the text empty, Cutfac skips the purpose and keeps the other answers.

Nothing is made from it during the first launch. A template took the agent minutes, and what came
out was a spec for the agent that the user couldn't judge yet. Instead the answers are context:
`brief.md` and the material in `about.md`, which the agent reads before every template and video.
The first launch ends by offering a sample to try while the agent reads: three short motion
graphics made with code (bold, calm, playful, in `samples/`), shown playing side by side. Each is
one HTML canvas page drawn as a pure function of time, after prompts creators ran on Opus 5.5 (a
showreel, a logo that assembles itself, an app's update reel), rendered frame by frame in headless
Chromium by `render.mjs`, the way those videos were made; its words are in `copy.json`. The one
picked is copied into the workspace in the user's language, with its code, fonts and words, and
opens in the editor with a guide card that moves on as the user does each part of the core loop:
play it, draw a box on the title, send the suggested request to change it to their product's name,
then ask for two versions and compare. The copy is practice, so it uses none of the free version's
videos: the app's `videos.log` (and its keychain copy) marks it a sample, so neither copying it in
nor working on it counts, and it stays editable past the limit; editing its folder can't make
another video one. Only the first sample on a Mac is free: copying another counts as a new video. While
the user picks, one quiet line beside Skip says the agent reads in the background and nothing waits
on it, then that it is done; a line under the heading read as a loading screen to wait out.
The guide's last card,
or Skip on the offer, opens an empty editor for the first video of their own, so asking for it is
the next thing to do; a template can come from a video the user likes later, through Templates. The
empty video
costs no free video until work on it starts, and it takes its title from its first request. The
agent reads the material during the rest of the first launch (see Before the workspace), and the
reading ends with three first videos for the platforms in the brief, in an `ideas` block, each its
platform, length, a short title and the request to make it, detailed enough for a good first cut from that one request (`tiktok 15 | … | …`). Over the
request box, while the agent still reads, the editor says so; then each idea is a starting point
by its title that writes that request in, to send as it is or change, and with
no ideas the usual starting points stand. A source the agent
couldn't read keeps its section marked not read yet, so the next agent that works reads it. Back
on the board, before any video, the empty board offers New video beside what the agent knows,
which opens the Brief page, with turning on screen recording, app use and notifications
underneath as quiet links.

### The brief

The purpose, platforms and the user's own words are saved as `brief.md` at the workspace root, so
each workspace has its own: one for promoting an app and one for a personal brand keep separate
briefs, as they keep separate templates. A new workspace asks for its brief with the same form as
step 3. Every later agent run and the MCP tools read it, so the next template and every video start
from the same context. The front matter holds what the app reads, the body is the user's own words:

```markdown
---
purpose: promote
platforms: [tiktok, shorts]
---

Short videos that promote my app. Light and friendly.
```

The person and the agent edit the same file:

- **On the board**, the top of the sidebar, under the workspace name, sums the brief up in a line
  ("Promote my app · TikTok, Shorts"). Clicking it opens a sheet with the step 3 form: purpose and
  platforms to pick, and the body as free text. Saving writes `brief.md`. No menu item or settings
  page of its own. Material isn't part of it; it lives in `about.md`, as anything learned does.
- **In words**, the user tells the agent while working ("I'm doing Reels now too"), and the agent
  updates `brief.md` through the `update_brief` MCP tool and says what changed in one line. The
  sheet shows the change at once.

The gallery is a list of links, each with a title, a line on what it is and its license. It lists
only references with a license that allows reuse; a link pasted in is the user's call. For now the
list is built into the app. It is to move to cutfac.com, which the app fetches, so it grows without
a release, and each entry is to gain a preview clip: a short cut of the reference's own demo, hosted
with the source and license beside it, so the gallery doesn't break when a repository moves its
files.

It starts with references that are ready to use as they are, not collections the agent would have
to search:

| Reference                                                                           | What it is                                                                     | License |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------- |
| [lemomo-ai/lemo-opuscar](https://github.com/lemomo-ai/lemo-opuscar)                 | A Claude Code skill with 51 film styles, each a prompt and a demo made in code | MIT     |
| [Vincentwei1021/mg-styles-15](https://github.com/Vincentwei1021/mg-styles-15)       | 15 motion graphics styles, with prompts and source                             | MIT     |
| [JohnHeibel/ClaudeAnimationBase](https://github.com/JohnHeibel/ClaudeAnimationBase) | A starter kit for hand-painted cartoon animation                               | MIT     |
| [mexicat/pdoom-video](https://github.com/mexicat/pdoom-video)                       | A finished lyric music video, rendered locally                                 | MIT     |

The core stays domain-agnostic: the gallery and the brief are data, and nothing in the app knows a
niche.

### The board after

The board opens empty, on New video, with what the agent already knows: a line naming the learned
material, which opens the Brief page with `about.md` as the agent reads it, and Turn on for
notifications.

### Agents see the same state

The checks behind each step are also the workspace state that the MCP tools report: no template
yet, a template that is incomplete and why. An agent the user talks to outside the app finds out
what is missing, and how to fix it, from the tools it already calls.

### Out of scope

- The license key stays in the menu. The free plan reaches the first video without one.
- No path for upgrading users: there are none yet with a workspace to carry over.
