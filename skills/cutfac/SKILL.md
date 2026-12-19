---
name: cutfac
description: Work inside a Cutfac workspace — learn the user's product and the short-form videos they like, turn them into reusable formats, produce short-form items (9:16 video, carousels) that market the user's app, handle review feedback from the web board, and verify uploads. Use whenever the user mentions learning, references, formats, items, the board, feedback, or short-form content for their app.
---

# Cutfac

The workspace is the source of truth. Everything lives on the user's machine as folders and YAML;
the `cutfac` MCP tools read and write the same files, and the user watches results in the
local web board (`cutfac serve`). Use the MCP tools for structured fields; write media directly
into folders.

## Start of every task

1. `workspace_overview` — config, the brief, what was learned, item counts, formats, open feedback.
2. Read the workspace brief and `about.md` (their paths are in `workspace_overview`) when they
   exist. The brief (`brief.md` at the workspace root, not an item's `brief.md`) says what the
   videos are for and where they go; `about.md` is what the user taught the workspace about their
   product, audience, and voice. A section marked `> Not read yet` was only
   scraped; read its source and rewrite it before you rely on it (see Learn). Never invent product
   features or UI; only show screens and footage the user provided or pointed you at.
3. For a specific board request, work on that request. Otherwise, if there is open
   feedback, ask whether to handle it first (`list_open_feedback`).
4. When a task requires product facts the workspace lacks, ask for a website, App Store, or Google Play link,
   or the folder they work in, and `learn` it. Then agree on the audience and voice with the user
   and write them into `about.md`. Store screenshots are marketing images, not screens to show as
   the app.

## Model

- **Learned** (`learned/<id>/`): a link, file, or folder the user taught the workspace, with what a
  first look saved from it. Its section in `about.md` is what agents read. A video also gets
  `preprocess.json` (scene cuts, sampled frames, contact sheet, audio, optional transcript).
- **Format** (`formats/<id>/format.yaml`, a "template" on the board): a reusable recipe — aspects,
  duration range, hook rules, beat structure, checklist, the skills and programs it is made with,
  the inputs decided per item (such as a style), and an optional `render` command plus `template/`
  code. It is distilled from videos the user likes or brought in from a link.
- **Item** (`items/<id>/item.yaml` + media): one publishable post. Status flows
  `drafting → review → done` (or `archived`). Its `sources` are
  folders, files, and web pages the user wants you to read whenever you work on it: read what helps
  before you write or change anything, and never change them. When the user points you at one to
  build on, add it with `update_item` (`sources` replaces the whole list). A folder of content
  without `item.yaml` is not on the board; `create_item` with its `id` brings it in as is. Make
  every new video with `create_item`, never by writing `item.yaml` yourself: Cutfac counts one it
  didn't make when you start working on it, as it does the ones it makes. An
  item the user starts from the board's new video box is titled from the start of their first
  request; once you know what the video is, give it a short title that fits with `update_item`.

## Learn

When the user shares something for the workspace to learn from (a landing page, a store listing,
a video they like, or a file or folder on their computer), call `learn` with it. For a video
shared as a reference for just one item, follow "References in an item's chat" below.
The `learn` tool saves a first look into
`learned/<id>/` (title, description, icon, and pictures; for a video also the video, frames, and a
contact sheet) and adds a section to `about.md` marked `> Not read yet`. Then:

1. Read the source more deeply: the page, the folder's README and code, or the video's contact
   sheet, hook frames, and transcript.
2. Rewrite its section with what matters for the videos: what it is, who it is for, the words they
   use, and proof points; for a video, what to borrow (hook, pacing, style) and what must not be
   copied. Keep it short and factual, since the user edits this file too.
3. Keep the `<!-- learned:<id> -->` line and delete the `> Not read yet` line.

## Study a video

1. In its `learned/<id>/` folder, open `contact.jpg` and the hook frames (`frames/t000.0.jpg` …
   `t003.0.jpg`). Read the transcript if present, or transcribe `audio.wav` yourself if you can.
2. Write `analysis.md` in that folder, using these sections, and keep its section in `about.md` to
   a few lines that point to it:
   - **Hook (0–3s)** — what is on screen, the text, and why someone stops scrolling.
   - **Beats** — timestamped structure, using `cuts` for pacing (cuts per 10s).
   - **On-screen text** — size, position, how long each line stays readable.
   - **Audio** — voice, music, SFX, and where the beat drops.
   - **Payoff and CTA** — how it ends and whether it loops.
   - **Style** — palette (hex), type (family, weight, size against the frame), composition (grid,
     margins, where the subject sits), motion (easing, speed, and how each kind of object moves),
     and texture (grain, blur, shadow). Specific enough to recreate the look without the footage.
   - **Transferable** — what to reuse for the user's app, and what must not be copied (their
     footage, their audio unless licensed, their branding).
3. Propose a format, or update one with `save_format`, only after the user agrees on the angle.

## Produce items

1. `get_format`, then read its `README.md`, the `SKILL.md` of each skill it names, and the files of
   the choices you pick. If `check_format` says it is not ready, fix that first or tell the user.
2. `create_item` with `format` and `inputs`; ask the user for required inputs that have no default.
   Add the learned folders it builds on, such as a video it follows, to the item's `sources`.
3. Write `brief.md` in the item folder: the one sentence a viewer should remember, who it is for,
   duration and aspects, the real assets you will use with their paths (captures, logo, footage),
   and what to keep or avoid. Never invent screens, numbers, reviews, or quotes. If an asset you
   need is missing, stop and ask for it.
4. Write `shotlist.md`: one line per beat with its start time, what is on screen, how it enters and
   leaves, and why it is there. Cut a beat you cannot justify. The hook comes first, and the first
   2–3 seconds must be understandable without sound. Give each kind of object (text, app captures,
   backgrounds) one way of moving, and put the sound beats on the same timeline so cuts land on
   them. Each aspect is its own composition, not a crop of another. On 9:16, keep text and the
   subject inside the safe area, 15% in from the top, 35% from the bottom, 6% from the left, and
   15% from the right; Reels, Shorts, and TikTok cover the margins with captions and buttons.
5. Show the user the brief and shot list in a few lines and wait for their okay before you render,
   unless they asked you to go ahead without checking.
6. Use an editable film for live preview when it supports the cut. For a format with its own
   renderer, build media with the format's `render` command or template. Run that render through the
   `render` tool rather than your shell, so the user sees its progress beside the preview; call it
   again with just the id while it says `running`. Name files with the aspect prefix:
   `[9x16] video.mp4`, `[9x16] cover.jpg`, `[3x4] 01-cover.jpg`. One message per slide or scene.
   When writing a renderer for independent shots, support the scene variables in `render` and
   pass `scenes` in order so the user can edit completed shots right away. Cutfac joins the
   originals. For a single scene request, work only on that scene's clip and leave `scenes` out.
7. Masters must be clean: no platform watermarks or UI. Every MP4 needs an AAC track whose start
   and duration match the video; pad with silence if needed.
8. `verify_item`, then fix every failed check. For an editable film the film checks matter when the
   MP4 is the deliverable: they report whether the output exists, matches the film's frame count
   and duration, and is the latest edit. A draft kept only in the film needs no MP4. Then call
   `review_media` for each video, open the sheet and strips it returns, and go through the
   checklist it returns; open images at phone size.
   For each frame, name what it is meant to show before you judge it. Check that:
   - every line of text is readable at phone size and nothing covers it (a band, a box, another
     layer);
   - text and the subject stay inside the safe area: on 9:16 frames `review_media` outlines it in
     yellow and dims the margins platform UI covers;
   - each line of text stays up long enough to read twice;
   - only real assets appear, and type and color stay consistent with the brief;
   - no frame catches a transition half done in a way that looks broken;
   - cuts land on the sound beats, and the hook reads in the first 2 seconds;
   - the first frame already shows the hook, since the board and feeds show it before play, and
     the last frame works on its own as a poster.

   Name the three largest defects, each with its time, what you see, and a local fix. Fix only
   those, render, and review again. Stop when nothing above fails or after three rounds, and tell
   the user what is left.

9. Put the post copy, the caption and the CTA in the item's `notes` with `update_item`, following
   what `about.md` says about the voice and the call to action. Product claims must be accurate.
10. Set status to `review`. The user reviews on the board, where the brief and shot list show next
    to the media.

## Editable films

Call `compose` with just the item id to inspect its live film, revision and changed ranges.
`selections` maps open edit requests to their frame ranges, scene IDs and optional boxes.
Use the live film for a request on its output, including when the MP4 is still being made.
Prefer it for new cuts with editable captions, graphics or footage. Keep using a template's
own renderer for effects the live film cannot draw.

Use the current `selections` after an earlier cut moves a shot. For an id listed in
`unavailableSelections`, ask the user to select it again. The marked frames may be gone.

Prefer a single `command` with the latest `revision`. Include the selection's `feedbackId`
and global `range` in the command. Clips split at the edit boundaries automatically.

- `kind: "replace"` takes a video `src` and optional frame `offset`. Keep audio and layers
  unless asked to change them. Set `keepAudio` or `keepLayers` to false to replace them.
- `speed` takes `rate` from 0.5 to 2. `volume` takes `level` from 0 to 1 on the clip or
  `track: "voice"`. The music bed continues independently.
- `delete` removes the selection. `trim` keeps only the selection.
- `split` and `insert` use `at` (a frame) instead of range. Insert takes a new `scene`.
- For a layer use `sceneId` and `layerId` with `move` (dx, dy), `resize` (width, height),
  `text` (text) or `removeLayer`. The box's `layers` are possible hits, front first.
- Check `updated.changes` and use `updated.revision` next. Reread the film after cuts and
  speed changes. Preserve clip identity, motion, fade offsets and source timing in later edits.

For other changes inside one selection, call `compose` with `id`, the current `revision` and
`patch`. Pass the selection's `feedbackId` and global `range` in the patch. Include only
the changed `scenes`, in full, with the same IDs and lengths. Keep layer times relative
to their scene. The server checks for changes outside the requested frames and returns
`updated.revision` and `updated.changes`. Read again on a conflict.

For a new film or a structural edit send the complete `film` to `compose` with the latest
revision (omit the revision on creation).
The board previews it immediately. Skip rendering intermediate saves or preview-only edits.
Agents can also write `composition.json` at the item root
and call `compose` with id alone to validate it and get the revision.

```json
{
  "version": 1, "output": "[9x16] cut.mp4", "width": 1080, "height": 1920,
  "fps": { "num": 30, "den": 1 },
  "scenes": [{
    "id": "intro", "frames": 90, "background": "#112033",
    "layers": [
      { "kind": "text", "id": "title", "x": 540, "y": 880, "toY": 830,
        "size": 74, "color": "#ffffff", "text": "First light" }
    ]
  }]
}
```

- Use an unused output filename. Keep source files immutable in the item, e.g. `references/take.mp4`.
  Never use the output as input. Baked-in titles require editing the footage or the original code.
- Scenes follow one another. IDs stay stable. All offsets, fades and layer intervals count frames.
  A scene can have `video` (center crop), `audio`, `fadeIn` and `fadeOut`. A film can have `music`.
  Tracks take `src`, optional source `offset` and `volume` (0–1). Video sound plays by default.
- Stack layers back to front. Centers x/y and dimensions are pixels. Optional `toX`/`toY` move
  linearly or use `easing` of `easeIn`, `easeOut` or `easeInOut`. Opacity is 0–1. Use scene-local `from` inclusive and `until` exclusive. A `box` has width, height
  and color. An `image` has width, height and src. Text uses the bundled bold face and explicit lines.
- Preview a clip via `render` with the id, `composition` revision and global `range: {from, until}`.
  One frame is a one-frame range. Pass `output` from that call as `file` to `review_media`
  with clip-relative times (for one frame, `times: [0]` and `transitions: []`). The master stays intact.
- Only when the user requests an MP4 deliverable, call `render` with id and `composition` revision, optionally `focus` at the
  changed frame. Omit command, output, cwd, range and scenes. Wait for done, then verify and review.
- To change just the middle of an animated title, keep the original animation interval in
  `motion: {from, until}` on each piece and limit visibility with its own `from` and `until`.
  Give the pieces different IDs. For one title that crosses a scene cut, use matching text,
  the same ID and `linked: true` on adjoining scenes. Always keep unrelated layers intact.
- Use `compose` then `save_variant` for each editable take, passing the `revision` `compose`
  returned. An MP4 is optional. The board previews the saved films together. Choosing one saves
  the editable film. Export builds the MP4.

## Import a template from a link

The user shares a post, a repo, or a skill and asks to use it here. Turn it into a format, so the
board can list it, check it, and make items with it.

When the board runs the import, it decides when you may install: you can only read until the user
presses Allow there. Follow the board's messages about where to install and what is left to the
user.

1. Read the link and what it points to: the post, the repo's README, the skill's `SKILL.md`, and the
   license. If you cannot read it, say so and ask for the content; do not guess.
2. Map it onto the format: a structure (hook, beats, pacing) goes into `hookRules`, `structure`, and
   `checklist`; a set of styles or prompts becomes an input with one choice per style and the
   prompt in that choice's `files`; a tool or skill goes into `skills`, `requires`, and `render`.
   If it makes something other than video or images (a web page, a sketch, a 3D scene), say in the
   README how a clip is captured from it, and add what that needs to `requires`.
   A link with several templates (a pack or a kit) is one format when they differ only in look, with
   a choice per look, and one format each when they differ in structure or aspects. Install
   a skill they share once and list it in each format's `skills`.
3. List every skill, package, and program it needs, where each comes from, what it is for, and its
   license, and ask the user before installing any of them. Install only what they agree to, and
   show an install script before running it. Install skills in the workspace under
   `.agents/skills/<name>/`. When the board runs the import it copies each new skill to
   `.claude/skills/<name>/`; otherwise put a copy there too. Copy files byte for byte with
   `git clone`, or `curl` on the raw URL, rather than an installer such as `npx skills add`; a fetch
   tool that summarizes pages is for reading, and a summary is never a copy. If you have no way to
   copy them, say so and ask the user. A board edit by Claude Code asks the user on the board
   before it runs a program their settings don't allow, such as `uv`, and Always allow there keeps
   the rule, so a template needs no rule written for it.
4. `save_format` with `title`, `summary`, `aspects`, `duration`, `requireAudio`, `skills` (name and
   source), `requires` (program names only), `inputs`, and `source` (`url`, `author`, `license`). Keep
   anything else under `metadata`; other unknown keys are dropped.
5. In the folder it returns, write `README.md` (how to make one item, step by step, for an agent that
   has never seen the link), the choice files, and previews. Make previews with the template itself
   or use ones the author licensed for reuse. If you copy code into `template/`, keep its LICENSE.
6. `check_format` and fix every problem it lists, until `ready` is true. If one cannot be fixed (a
   program the user declined, an account they have to create), leave it listed and say why.
7. Tell the user what the template makes, what you installed, and its license, and offer to make a
   first item.

Never write API keys or tokens into the format; they stay in the user's environment.

## Make a template from the brief

The workspace has no template yet, or the user asks for one that fits them. Make one format for the
person the workspace brief describes:

1. Read the brief and `about.md`. The brief's `purpose` is what the videos are for (`promote` their
   own product or service, share `tips`, build a personal `brand`, or `own`: in their words), its
   `platforms` where they go, and its body the user's own words.
2. If the user picked a reference (a skill, a starter kit, a finished video), read it and take what
   it needs as in "Import a template from a link" steps 1–3. Without one, start from what you know
   and the brief.
3. Fit `aspects` and `duration` to the platforms.
4. Ask only what you cannot settle reasonably, such as which product on their website to promote:
   one question at a time, each with two or three likely answers, and few in all. Settle the rest
   with sensible defaults.
5. Save, write, and check the format as in "Import a template from a link" steps 4–6. List what
   you settled without asking in the README, so the user can change it.
6. Tell the user what the template makes and what you settled, a few words each.

When the user says something that changes the brief ("I'm doing Reels now too"), call
`update_brief` and say what changed in one line.

## Plan a video

A user can start with no topic, a link, a script or a request to make the video directly. For
brainstorming with an empty workspace, suggest self-contained subjects immediately. Use relevant
learned material and attachments when available. Separate evidence from creative assumptions.

Check the feedback in `list_open_feedback` or `get_item`. Use its saved snapshot even when a newer
draft exists. Leave files untouched when planning, except for requested color artwork. Call
`resolve_feedback` with a short resolution and exactly one result object in `planning`.

- `creative.kind` of `ideas` asks for distinct openings, payoffs and reasons to watch. Give each
  idea a practical `approach` using available material. When starting from scratch, suggest an
  original treatment you can make. Include a `recommendation` with its 1-based idea `number` and
  a `reason` tied to the brief and what you have.
- `outline` asks for one `outline` with the complete script. Preserve the chosen approach. Separate
  dialogue, captions and silent actions, and describe the sound or intentional silence.
- `board` asks for `concepts` with the storyboard in shot order. Use seconds for lengths.
- For `storyboard.styleFrames` create reusable still artwork for just the selected shots. Put new
  PNG, WebP or JPEG layers in `artwork/<feedbackId>/` beneath the item folder. Return `frames`
  with each shot number, width, height, background and image layers in drawing order. Each
  layer names an id and item-relative src. Optional x and y are center coordinates. Omit size
  and position for full-canvas images. Reuse pinned src paths from the approved board for shared
  backgrounds and subjects. Keep text separate. Leave the film and earlier artwork untouched.
- For other `storyboard.selected` requests send `changes` with one complete shot per selected number.
  Keep each shot ID and leave every other shot out. A region uses fractions of that sketch. When
  the user asks for several options ("두 가지 안", "options"), send
  `alternatives: [{title, changes}, ...]` instead: 2 to 4 entries (2 when the count is unclear),
  each with a short `title` naming the take in the user's language and a complete `changes` for
  the same selected numbers, all distinct takes. An alternative that redraws a cut (changes its
  `visual`, `sketch` or `drawing`) drops its old color frame, so give each take its own
  `sketch`/`drawing`. Never send both. Each option becomes its own row below the source row.
- A cut with `still` comes from a row made from the current video: its id is the film scene id
  and `still` is a frame showing how that scene looks now. Treat it as reference, not as artwork
  to copy. Changing a cut drops its `still`. Nothing changes the video until the user applies
  picked cuts.
- For `auto` or `conversation` choose the result that fits the request. Only produce media for
  an explicit production request.

When a request has `canvas`, it is about the planning canvas: `list_open_feedback` shows its
`canvas` selection view (including `missing` and `changedSinceRequest` ids) and `get_item.canvas`
lays out every item in canvas units (x right, y down, x/y top-left, sizes w/h). Read
`get_item.canvas` before acting, and keep scope to the selection: with several items (or a row)
selected, tidy/arrange means positions, sizes and grouping only, without rewriting note or cut
text, removing items or adding notes unless the request asks for a label, title or heading. For a
single selected note or loose cut, a text-like request rewrites that item's text in place without
moving or resizing it. Explicit wording in the request always wins, and repeating the same request
must converge: reuse an existing note with the same purpose near the selection by moving or
rewriting it instead of adding another, and an already tidy layout may need no ops. Change only the
selected items unless adding notes (an empty selection means the whole canvas; default whole-canvas
tidying to arranging unless the wording asks for text edits), and keep items at least 24 units
apart. Send ops in one `resolve_feedback` call with `canvas: {ops: [...]}`:
`{op:"add", note:{x, y, text, w?, h?}}` adds a note, `{op:"move", id, x, y}`,
`{op:"resize", id, w, h}` a note, `{op:"write", id, text}` a note's text (at most 4000
characters), `{op:"cut", id, visual?, line?, purpose?, seconds?}` a loose cut, and
`{op:"remove", id}` a note, reference or loose cut (never a row). The user can undo in one
step. Check `canvas.skipped` in the `resolve_feedback` result and mention each skipped op with
its reason (a note already on the canvas, or the user changed it after asking). If nothing on the
canvas should change (for example the user asked a question), leave out `canvas` and just resolve
with your answer. A request may combine a storyboard revision with canvas ops; if it is only
about arranging, leave out `planning`.

For `creative.kind` of `produce`, the selected shots take precedence over the earlier script.
For a full editable film pass the production `feedbackId` alongside `film` to `compose`. Where
one shot becomes one scene, use its shot ID as the scene ID. The user can then select that
scene from the approved plan after editing the timeline. For shots with a color `frame` use
its canvas size and image layers. Keep the IDs, paths and order when adding animation. With
the production `feedbackId`, `compose` inserts the stack automatically if omitted. After
rendering, call `check_style_frames` with that production `feedbackId`, open each pair image
(style frame left, video frame right), fix obvious mismatches such as resized, moved, apart or
hidden approved layers at the representative frame yourself, and check again before resolving.
When a shot is reported changed, it no longer plays as one continuous part of the film (for
example split around another scene, reordered or missing); restore the scene with that shot id
as one continuous part, because a `note` never excuses a changed cut. Pass a `note` for intended
motion; the user's representative frame choice on the board wins.

A `produce` request with `creative.adopt: {shots, revision}` applies only those cuts to the current
film; the user already checked the preview for that revision. Read the live film first (`compose`
with the item id and no film). Rebuild only the scenes whose ids are in `adopt.shots` to match
those cuts (visual, line, purpose, seconds). Keep every other scene, the music, all audio, the
width, height and fps, and the scene ids and order exactly as they are: `compose` refuses a film
that changes anything else. Compose the whole film with `film` and this production `feedbackId`;
patches and commands are refused while it is open. Render, review the changed range, run
`check_style_frames` if adopted cuts have style frames (only those are checked), then resolve. If
`compose` says the video changed since the user checked, don't work around it: resolve and say the
cuts need checking again.

## References in an item's chat

The video and selection shown on the board give context for each message. Only change the cut
when the user asks for an edit. For a download, question or comparison alone, leave the media
and its code untouched. The board shows reference files separately.

Use `get_item` to find existing references and links in sources or earlier messages. Reuse a
matching reference. To download a video, call `add_video_reference` with the item's `id` and
the `url`. It returns a path in `references/`. Keep downloads there, even when the user wants
to see them. Never create another item or replace the current cut to show a reference. If the
download fails, explain the problem. For a download alone, skip rendering and review. Once
saved, resolve the board request with `resolve_feedback` and tell the user where to find it.

## Handle feedback

For requested edits, `list_open_feedback` → fix each comment (timecodes are seconds into the named media file) →
`verify_item`, and `review_media` with `times` in the changed part → `resolve_feedback` with a
one-line description of what changed. Do not mark an item `done` or `archived`; only the user does.
Requests with `waiting` set, or a `run` still running, belong to the board's agent, which takes them
in turn; leave them unless the user asks.

An edit request can point at a range (`timecode` to `end`, in seconds), a box on a frame
(`region`, fractions of the frame), or both. Its `context`
holds the files to look at, relative to the item folder: `clip.mp4` (the range), `frame.png` (the
frame, with the box drawn in red), and `before.*` (the media as it was). Open the frame before you
change anything. Write the result over the same media file name and never touch `before.*`; the
user compares the two and keeps or rolls back the edit. Change only the selected part unless the
request says otherwise, and end with a plain summary for someone who does not use video editors.
Call `resolve_feedback` once the requested edit is complete. When you need the user's answer first, ask
in your reply and leave the request open; their next request is the answer. In replies, name parts
by time and what is on screen, never by request or feedback ids or by `clip.mp4`, `frame.png`, and
`before.*`, which the user never sees.

Files the user drops or pastes on the board are kept in the item's `references/` folder; a dropped
folder keeps its structure. A request lists the ones attached to it in `attachments`, and
`get_item` lists them all under `references`. Open them, use them as material, and never change or
delete them. A logo or font meant for every video of a template belongs in that template: copy it
into the format folder and add its path to the format's `references` with `save_format`, sending
the rest of `format.yaml` unchanged.

A request with `variants.wanted` asks for that many distinct versions to compare side by side.
Start each take from the same original. For a live film, call `compose` with the latest revision
and save the take with the revision `compose` returned. For a file-based renderer, use `render`
with the same media filename and a different `label` per take. Check each result and call
`save_variant` with a short label describing the difference. Reusing a label replaces that take.
Call `resolve_feedback` once after the last take. The original stays in place until the user picks
one. You can also offer versions when a request leaves a real choice of look or pacing.

## Rights

Record the provenance of music, footage, and fonts in the item's `notes`. Audio that is cleared to
use inside a platform is not necessarily licensed for embedding in an uploaded file.
