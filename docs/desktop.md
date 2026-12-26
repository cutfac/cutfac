# Desktop app

```sh
bun run desktop           # build the web UI and Electron shell, then open it
bun run dist:desktop      # unsigned macOS app in release/, with the server compiled as a sidecar
bun run release           # signed, notarized and uploaded release, tagged on GitHub (see Releasing the app)
```

The app runs the same server as `cutfac serve` as a sidecar on `127.0.0.1` and opens the board in
its window.

## Dictation

Building the Mac app requires the macOS 26 SDK or later. `bun run build:electron` compiles the
small Swift bridge to Apple's Speech framework. The browser board runs without it.

Click the microphone in a new video, an edit request or a box drawn on the frame. Control-Shift-M
starts and stops recording when the text box has focus. Recording pauses video playback and
stops after one minute. Esc discards a recording. The first click requests microphone access
from macOS. If you decline, the next click opens the Microphone pane in System Settings.
Only the board's main frame can request access. macOS versions before 26 also ask for speech
recognition permission.

The app pipes audio to the bridge in memory. Apple transcribes it on the Mac in the board's
language. With automatic correction on, the selected CLI proofreads the new text in a separate
session using Claude Haiku or GPT-6 Luna. You can keep typing, send the original immediately,
or restore it with the undo button. An unavailable agent or failed correction leaves the original
text in place. Settings → Dictation controls this for every workspace on this Mac.

## Updates

The released app checks its feed at launch and every four hours, downloads a newer version in the
background, and offers to restart once it is ready. Choosing Later installs it the next time the app
quits. The app menu also has Check for Updates… and License Key….

The feed is served by cutfac.com and needs no license key, so the free version updates too. The
license key from checkout unlocks the paid plan: the app keeps it in its settings and asks
cutfac.com at launch and once a day whether its plan is active. Without an active plan, or offline
for more than a week, the app is the free version again. Runs from source (`desktop`,
`desktop:dev`) never update.

The free version counts the videos made on the Mac in `videos.log` in the app's data folder, under
the account's home whatever `HOME` says, and the released app keeps a copy of that count in the
login keychain, so losing the file loses no count. It reads and writes the copy only through
`/usr/bin/security`, and only while the keychain is unlocked, so it never asks for a password; with
the keychain locked or unavailable it counts from the file alone. Builds from source keep no copy.
On a paid plan, status checks neither read nor sync the copy; creating a video or counting one on
first work still adds to it.

## Releasing the app

One command ships a release, from a clean `main`:

```sh
bun run release          # release the version in package.json
bun run release patch    # or minor, major, or a version: bump it with `bun pm version` first
bun run release --dry-run  # build, sign and notarize the version in package.json; publish nothing
```

A dry run copies, builds, signs and notarizes `HEAD` as a release would, then reads the bucket's
feed, lists the files a release would upload, and tries the push with `git push --dry-run`. It
skips CI's checks, the agent check and the bump, and it never writes the bucket, tags or pushes.
It reports what would stop a real release, like uncommitted changes, without stopping for them.

It reads its credentials from `.env.release`, which git ignores:

- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` to notarize
- `CUTFAC_RELEASES_BUCKET`, `CUTFAC_RELEASES_REGION` for the private S3 bucket the builds go to
- `CUTFAC_POSTHOG_KEY`, the project token of the PostHog project error reports go to, which the
  build writes into the app (see Error reports and usage statistics)
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` for a user that can read and write `mac/` in it

Give that user only `s3:PutObject`, `s3:GetObject` and `s3:AbortMultipartUpload` on the bucket's
objects and `s3:ListBucket` on the bucket, which lets the first release see that no feed exists yet.
It never deletes or changes bucket settings. The site holds no AWS key: it signs CloudFront links,
and only that distribution may read the bucket.

Before the long build, the script checks in seconds that every variable is set, the keychain has a
Developer ID Application certificate for `APPLE_TEAM_ID`, `gh` is logged in, and `main` has no
uncommitted changes a build would pick up and isn't behind `origin/main`. It lists everything to fix
at once. It then refuses a version that is already tagged or not newer than the published one, and
runs the checks CI runs. A bump is committed as `chore(release): <version>` only once they pass;
until then a failure puts `package.json` back.

Then it copies the release commit to `release/source/` and builds there, with its own `dist/` and
`release/`, so a running `desktop:dev` or a file being edited in the checkout can't reach the app.
It signs under the hardened runtime, notarizes, and uploads the dmg, the zip and their blockmaps to
`mac/`, then `latest-mac.yml` last so no app sees the release before its files.
cutfac.com hands out short-lived CloudFront links to these files: the dmg from its download page and
the rest to the app's update checks. The feed is never cached and build files never change, so a
release needs no cache invalidation.

Last, it tags the commit it built `v<version>`, pushes that commit to `main` and the tag together,
and creates a GitHub release with no files attached, whose notes list the features and fixes since
the last tag. Commits made on `main` while the release built stay local, and a `main` that moved on
GitHub meanwhile stops the push.
If that step fails, the builds are already out and the script prints the commands left to run.
It ends by reminding you to add the version to cutfac.com's changelog, which is written by hand
from those notes.

The feed is the `publish` url in `electron-builder.yml`, and every build keeps the URL it was built
with. To move the feed, publish one release that points to the new place while the old one keeps
serving.

To sign and ship your own build, put your own Apple account, bucket and key in `.env.release` and
point the `publish` url at a feed you serve. The app fetches `latest-mac.yml` from that url, with
the files it names next to it, and sends no license key with them.
`dist:desktop` builds stay unsigned and need none of this.

## Feedback

People can tell the Cutfac team something three ways: "Send feedback" in the sidebar, a message
that starts with `/feedback` in the editor's message box, the box prompt or the import chat (it goes
to the team, not the agent), or by asking their agent, which calls the `send_feedback_to_cutfac` MCP
tool. Agents that list MCP prompts as commands also offer the `feedback` prompt,
`/mcp__cutfac__feedback` in Claude Code, which takes the message after it or asks for one. The
agent shows them the exact text and sends it only once they agree. The board posts to
`/api/team-feedback`; the MCP tool sends from the MCP server itself. Either way
`https://cutfac.com/api/feedback` gets the message, an optional reply address, the app's version,
platform and language, which way it came, and the agent, if one was involved.

In the desktop app, feedback can also carry the app's recent log (see Logs): the newest days, up to
1 MB, gzipped as `cutfac-logs.txt.gz`, which cutfac.com attaches to the mail. With a log to send,
"Send feedback" ends with two buttons, "Send with log" and "Send without log", and picks neither;
Enter sends without it. Above them it says what the log holds, shows it on request, and says how
many errors it has had lately. Without a log there is one "Send". The agent asks first and passes
`logs: true` only if the person agrees. A `/feedback` message sends no log. Feedback sent with its
log, while the person sends error reports, also carries the install ID, so the team can find that
install's reports; other feedback never does. Nothing else is sent.

## Logs

The desktop app keeps a log of its own in `~/Library/Logs/Cutfac`, or `Cutfac Dev` for the dev
build, a file per process and day: `app-` for Electron's main process, `server-` for the board's
server, `mcp-` for the agent tools. Each line is JSON: what the app logged at info level and up,
and each top-level operation that failed, took a second or more, or answered an agent, with how
long it took. A tool call names the tool, never what the agent passed it, and says when it answered
with an error. The home folder shows as `~`, and the log never holds what is in a video, a prompt,
a chat or a key. A process that starts removes the days older than a week, then the oldest until
the folder holds 50 MB or less. The log stays on this Mac unless the person sends it with feedback.
The open-source CLI keeps none; from source, `CUTFAC_LOG_DIR` names a folder to keep one in.

## Error reports and usage statistics

A release build can report failures and count usage to the Cutfac team's PostHog project (US
cloud), once the person says yes. The first launch asks on its last step, on one screen with a
choice for each, "Share" and "Don't share" as equal answers and neither picked. A purpose left
unanswered is not shared, and nothing else asks again. Settings has a switch for each; nothing is
sent before a yes, and a no takes hold at once. A report is a
PostHog `$exception`: the failure's type and message with the home folder as `~`, the operation
that failed, the process (`app`, `server` or `mcp`), the app's version and platform, and the cause
up to 4,000 characters. Reports are grouped into issues by process, operation and type, and each
issue is named after them, such as `CommandFailed in render.run (server)`. Its only identity is
the install ID, a random ID made with the first answer that Settings can renew, and PostHog keeps
no person profile for it. Each process reports each failure once a run, and at most 20 of them.
Never a video, a prompt, a chat, a file's contents or a key.

The reports ride on the log: whatever the log keeps at error level, including a top-level
operation that failed, also goes to `ErrorSink`, which `src/errorReports.ts` fills. Only a build
made with `CUTFAC_POSTHOG_KEY` set can send them: `build:sidecar` and `build:electron` pass
`--env='CUTFAC_POSTHOG_*'`, which writes the key into the build, and the release script requires
it. Source builds and forks have no key, so they ask nothing and send nothing. The choice and the
install ID live in `telemetry.json` in the app's data folder.

Usage statistics, in `src/usageStats.ts`, count that something was done, never what it was about,
under the same install ID and with no person profile: `onboarding_finished` (`screen_recording`,
`accessibility`), `video_created` (`template`), `edit_requested` (`versions`)
and `take_kept`, each with the app's version and platform. No session replay and no autocapture.

## Running it from source

```sh
bun run desktop:dev
```

`desktop:dev` opens the desktop app on free ports. The board hot-reloads, the server restarts
itself when `src/` changes, and the app restarts when `electron/` changes. A server restart cuts
off any agent run in progress. Closing the app or Ctrl+C stops everything.

On macOS it runs as Cutfac Dev (`com.cutfac.app.dev`), a copy of Electron under its own bundle id,
so the permissions you grant it, such as an agent's computer use, stay with it and not with every
app built on Electron. It keeps its settings in `~/Library/Application Support/Cutfac Dev`, apart
from the released app's, so the two can run at once and the Dev Panel's Start over leaves the
released app as it was. The server, agent tools and `cutfac init` run from source keep their records
there too, such as which workspaces are trusted. Its icon is the Cutfac icon with a DEV band across the bottom, compiled with
Xcode 26's `actool`; without it the app keeps Electron's icon.

### Workspace switching smoke test

Use Argent against a cold launch of the bundled Electron main process with a temporary
`--user-data-dir`. Set its `settings.json` to a temporary `library` and the absolute `workspace`
path of A. Create A and B under `library/workspaces/` with `bun src/cli.ts init <path> --no-connect`.

1. From A's workspace menu, select B. Check that B becomes current.
2. Create C from the menu. Check that C becomes current, even if its folder already appeared
   before navigation finished.
3. Open A with Command-O. Cancel a second open and check that A stays current.
4. Relaunch with the same profile and verify A opens. Check the main log for IPC errors.

Opening the saved workspace alone misses a handler registered before its activation callback
was initialized. Check the board's current workspace after each switch.

### Planning canvas and apply smoke test

Use Argent against a cold Cutfac Dev launched with a temporary `--user-data-dir`, whose
`settings.json` points at a disposable copy of a workspace that has an item with a storyboard and a
produced video, never a real workspace. Argent's Chromium tools reach the app through its DevTools
port. After each step, check what is on screen and in `items/<id>/planning.json`, `item.yaml` and
`composition.json`.

1. Open the planning canvas from the editor (기획 캔버스). The working row is framed, with cut
   descriptions readable (zoom at least 66%). The single bar stays on one line with chat open.
   Open the arrow beside 시안으로 영상 만들기 (영상 만들기 without artwork) and choose
   요청 덧붙여 만들기… to open the production dialog. Hover or select a row to reveal 줄 복제 and
   줄 빼기. When applicable, 바뀐 컷 N개 영상에 적용, 작업 줄로 쓰기 and 가져오기 stay visible.
2. Move or zoom the canvas, go back to the editor and reopen it: the canvas returns to where it
   was left, also after reloading the window.
3. Add a note under the working row, then duplicate the row: the copy appears below, and the note
   stays in view.
4. Edit a cut (the 화면 field first): the bar shows a spinner, then 저장됨 for about two
   seconds. "수정 N개" stays visible and
   `planning.json` gains a draft for that version; "새 버전으로 저장" turns it into a new manual
   version (`origin: "edit"`) and clears the draft; 수정 취소 drops it after confirming.
5. Open the version menu (vN ▾) and choose 내 수정 전 보기 after your edit (AI 수정 전 보기
   right after an agent revision). Only the changed cuts are marked; the 지금 보기 chip
   returns to the current state. 버전 비교… in the same menu opens the comparison dialog.
6. Change two cuts, open 바뀐 컷 N개 영상에 적용 and uncheck one: the summary, warnings and
   estimate follow the selection. Apply: `item.yaml` gets a feedback entry with
   `creative.adopt.shots` listing only the checked cut. Reload the window while it runs: the row
   header and selection bar still show "N번 컷 적용 중", and another apply is refused.
   When it finishes, the editor selects and loops the applied scenes;
   `composition.json`'s revision moves.
7. Undo the request (이전으로 되돌리기): the composition goes back, and the editor no longer
   jumps to those scenes later. Check the main log and the board console for errors.
8. Reopen the canvas. ⌘K shows the 캔버스 group first. Dismiss it, choose 새 창에서 열기 and
   press ⌘K there: one palette opens in the detached window, none in the main window. The main
   window shows the video editor; play the video while the canvas window stays open. Edit a cut
   in the canvas window and check the editor's storyboard strip after it saves. Both windows
   share the same video and chat. Edit a note while splitting a clip in the editor, then press
   ⌘Z in the editor. The split goes away and the saved note stays in both windows.
   In the canvas window, draw a figure and press ⌘Z: the figure disappears and the video stays
   as it is. Open Apply on a changed row and preview an older video in the editor's history.
   The canvas window stays open, but Apply confirmation is disabled. Cancel the dialog and
   check that 새 줄 is disabled too. Return to the current video and both actions work again.
   Choose 다시 붙이기, detach again, move the window and close it itself: the editor stays.
   Reopen the canvas with 기획 캔버스; 새 창에서 열기 opens the window where it was. Choose
   다시 붙이기. H pans, V selects and holding Space while dragging pans until release.
   Double-click a card for 크게 보기, close it and press Enter on the focused card for 직접 편집.
   Finish editing the cut, double-click the viewed row's title and rename it. In the bottom pill,
   메모 focuses a new note, 자료 lets you place a reference and 새 줄 adds a row from the video.
   On a slow save, rename the row and detach: the window frames the new row. Repeat but close
   the window before the save finishes: it stays closed and the editor stays on the video.
   Select a note and a cut together and type a request. Have an agent remove the note while
   the board is saving. Sending the original selection should leave the prompt intact, show
   a notice and send nothing about the cut alone.

### Playback under load

Launch a muted test instance (`--mute-audio`) with a temporary profile and workspace. Use Argent
to open an item with an existing MP4. Start each case in a fresh process.

1. Hold five additional `EventSource` connections to `/api/events` open in the editor. Wait for
   all five and the editor's own stream to open. A fresh `/api/health` request must stay pending
   until a connection closes.
2. Test both sides of the item read. First hold the connections before the editor requests
   `/api/item`. Then repeat with the item response already received, holding it back from the
   editor until all six streams open. The player must have no buffered video at the start.
3. Click Play as soon as the button appears. Before closing any stream, check for a presented
   frame with `requestVideoFrameCallback`, a `playing` event and advancing `currentTime`.
   A poster or a strip of thumbnails alone cannot prove playback.
4. With a long MP4, seek outside `video.buffered` and check for a fresh range response (206)
   and a frame at the target time. Repeat more than six times across different positions and
   videos. Check that abandoned reads are cancelled and a new read can still start.
5. Close the five extra streams and confirm the pending health request completes. Relaunch
   with and without a saved preview. In a browser, check playback through the HTTP routes.
