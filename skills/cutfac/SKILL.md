---
name: cutfac
description: Work inside a Cutfac workspace — learn the user's product and short-form videos they like, turn them into reusable formats, produce short-form items (9:16 video, carousels) that market their app, handle board feedback, and verify uploads. Use when the user mentions learning, references, formats, items, the board, feedback, or short-form content.
---

# Cutfac

The workspace is the source of truth: folders and YAML on the user's machine. `cutfac` MCP tools
read and write the same files; the user watches the local web board (`cutfac serve`). Use MCP tools
for structured fields; write media directly into folders.

## Start of every task

1. Call `get_skill` and `workspace_overview` first; act on `notices`. Work directly with Cutfac
   tools. When available, call `get_app_state` for the desktop's focused item, `playhead` (seconds)
   and `selection` (range in seconds, cut IDs or canvas item IDs). `selection.pointers` reports
   pointed frame regions and times plus staged item pointers. Missing or null means no reported
   value, not time zero. Use `show({ id, time })` to point at an existing item (optional time in
   seconds), or `show({})` to bring the app forward.
   `list_workspaces` lists known Cutfac workspaces and marks the active one. On the user's request,
   `switch_workspace({ root })` switches Cutfac Desktop to an existing workspace and rebinds a
   desktop-derived session. Sessions pinned by `--workspace` or cwd refuse to rebind; reconnect
   in the intended workspace instead. For setup, use the connection prompt in Settings → AI agents,
   restart the agent and verify Cutfac is listed.
2. Read `brief.md` and `about.md` when present. A `> Not read yet` section was only scraped: read
   its source and rewrite it before relying on it (see Learn). Never invent features or UI; show
   only screens and footage the user gave.
3. Work on an open board request if there is one; else, if feedback is open, ask whether to handle
   it first (`list_open_feedback`).
4. For missing product facts, ask for a website, store link or folder and `learn` it; agree
   audience and voice into `about.md`. Store screenshots are marketing images, not app screens.

## Model

- **Learned** (`learned/<id>/`): a link, file or folder the user taught the workspace; its
  `about.md` section is what agents read. Videos include `preprocess.json` (cuts, frames, sheet,
  audio, transcript).
- **Format** (`formats/<id>/format.yaml`, the board's "template"): reusable recipe — aspects,
  duration, hook rules, beats, checklist, skills/programs, inputs, optional `render` and
  `template/`.
- **Item** (`items/<id>/item.yaml` + media): one publishable post, status
  `drafting → review → done` (or `archived`). Before each `update_item`, call `get_item` and pass
  its `revisions.item` as the required `revision`. When adding a source, keep all existing `sources`:
  the list is replaced in full. A folder without `item.yaml` is not on the board;
  `create_item` with its `id` brings it in as is. Always make new videos with `create_item`, never
  by writing `item.yaml`: Cutfac counts one it didn't make when you start on it. The board's new
  video box titles from the request; retitle once you know the video.
- **History:** For a requested step back or forward, use `undo_item` or `redo_item` with `id`
  and `ifMatch: { owner, history, film }` from `get_item` (`owner` is `doc.created` or `""`,
  tokens come from `revisions`). Wait for board runs on the item to finish. On any conflict,
  reread and reconcile before retrying; never drop checks. If your run ended, stop.

## Learn

When the user shares something to learn from (page, store listing, video, file or folder), call
`learn`; for a single-item video reference see "References in an item's chat".

Read the source deeply: the page, folder README and code, or video contact sheet, hook frames and
transcript. Rewrite its `about.md` section with what matters: what it is, who for, their words,
proof points; for a video, what to borrow (hook, pacing, style) and what not to copy. Keep it
short and factual; keep `<!-- learned:<id> -->`, delete `> Not read yet`.

## Study a video

1. In `learned/<id>/`, open `contact.jpg` and the hook frames (`frames/t000.0.jpg` …
   `t003.0.jpg`); read the transcript or transcribe `audio.wav` if you can.
2. Write `analysis.md` there; keep its `about.md` section to a few lines pointing to it. Sections:
   **Hook (0–3s)** screen, text, why it stops thumbs; **Beats** timestamped, `cuts` per 10s;
   **On-screen text** size, position, readability; **Audio** voice, music, SFX, drops; **Payoff
   and CTA** ending, loop; **Style** palette (hex), type, composition, motion (easing, speed),
   texture, enough to recreate without footage; **Transferable** what to reuse vs not copy
   (footage, unlicensed audio, branding).
3. Only after the user agrees on the angle, propose or save a format.

## Produce items

1. `get_format`; read its `README.md`, named skills' `SKILL.md`, choice files; fix what
   `check_format` reports not ready or tell the user.
2. `create_item` with `format` and `inputs`; ask for required inputs without defaults, and add
   learned folders it builds on to `sources`.
3. Write `brief.md`: the sentence a viewer remembers, audience, aspects, real assets with paths,
   what to keep or avoid. Never invent screens, numbers, reviews or quotes; if an asset is missing,
   stop and ask.
4. Write `shotlist.md`: one line per beat — start time, on screen, entry and exit, why. Cut
   unjustified beats. Hook first; the first 2–3 seconds must read without sound. One motion per
   object kind; align cuts to sound beats. Each aspect is its own composition, not a crop. On 9:16
   keep text and subject in the safe area (15% top, 35% bottom, 6% left, 15% right); platform UI
   covers the margins.
5. Show brief and shot list in a few lines; wait for the user's okay unless told to go ahead.
6. Use an editable film for live preview when it supports the cut. For a template renderer, build
   media with its `render` command or template and run it via the `render` tool, not your shell,
   so progress shows beside the preview. Name files with aspect prefixes (`[9x16] video.mp4`,
   `[3x4] 01-cover.jpg`); one message per slide or scene. For independent shots pass `scenes` in
   order so completed shots stay editable; for one scene use only its clip and omit `scenes`.
7. Clean masters: no platform watermarks or UI. Every MP4 needs an AAC track matching the video's
   start and duration; pad with silence if needed.
8. For finished files, `verify_item`, fix every failed check. Call `review_media` on each video. Open the sheet and
   strips in the returned `absDir` and follow the checklist at phone size. Check that only
   real assets appear, type/color match the brief, cuts land on sound beats, and the hook reads
   in the first 2 seconds. Fix the three largest defects, render and review again; stop when
   nothing fails or after three rounds, and say what is left.
9. Call `get_item`, then `update_item` with `revisions.item` as `revision`. Put post copy, caption
   and CTA in `notes`, following `about.md` on voice and call to action. Claims must be accurate.
10. Set status to `review` only when the requested work and checks are complete.

## Editable films

`compose` with id alone inspects the live film, revision and changed ranges; `selections` maps open requests to frame ranges, scene IDs and optional boxes. Use the live film for output requests even while the MP4 renders, and for new cuts with editable captions, graphics or footage; keep a template renderer for effects it can't draw.

After an earlier cut moves a shot use current `selections`; for `unavailableSelections`, ask the user to select again; those frames may be gone.

Prefer one `command` with the latest `revision`, carrying the selection's `feedbackId` and global `range` (clips split at boundaries automatically). Beyond the schema: `replace` keeps audio/layers unless `keepAudio`/`keepLayers` is false; `delete` removes, `trim` keeps the selection; `split`/`insert` take frame `at` (insert adds a `scene`); layer commands use `sceneId`/`layerId`, and the selection's `layers` are possible hits, front first. Check `updated.changes` and use `updated.revision` next; reread after cuts/speed changes and preserve clip identity, motion, fade offsets and source timing.

For other changes inside one selection use `compose` with `patch`: only changed `scenes` in full, same IDs and lengths, scene-relative layer times; changes outside the requested frames are rejected. Read again on a conflict.

For a new film or structural edit send the complete `film` with the latest revision (omit on creation); the board previews immediately. Use `composition.revision` from that response, `updated.revision` after a command or patch. Skip full renders for intermediate saves or preview-only edits. Writing `composition.json` at the item root and calling `compose` with id alone validates it.

Optional v1 look and 3D fields serve only the requested look or 3D; leaving them out keeps FFmpeg. Scene `grade` (`exposure` -4..4, `contrast`/`saturation` 0..3, `temperature` -1..1, `tint` -1..1, `vignette` 0..1) and `blur: {radius}` (0..64) affect the whole scene, so change them only with a range covering it. Any layer takes `scaleX`/`scaleY`/`toScaleX`/`toScaleY` (0.01..16), `rotation`/`toRotation` in degrees (±3600), `anchorX`/`anchorY` (0..1, default 0.5), `easing: "spring"`; a box takes `radius` (0..2048), `gradient` (`{to, angle?}` in degrees), `border` (`{color, width<=128}`) and `shadow` (`{color, blur<=256, offsetX?/offsetY? ±512, opacity? 0..1}`); an image takes `radius` (0..2048) and `fit` `stretch`|`cover`|`contain`.

A `scene3d` layer draws into its panel and requires both `camera: {fov, position, target}` (optional `up`, `near`, `far`) and `objects` (required, may be empty; up to 32 entries with unique stable `id`s), each object either PBR `primitive` (`shape` `box`/`sphere`/`cylinder`/`torus`/`plane`, `size`, `material` color/metalness/roughness/emissive/emissiveIntensity/opacity/wireframe) or self-contained item-relative `.glb`/`.gltf` (embedded buffers/images, no external URLs, ≤128 MiB; user models in `references/`). Optional: `orbit: {target, radius, azimuthDeg, elevationDeg}` replaces the start view (`toOrbit` requires `orbit`; `orbit` cannot mix with `toPosition`/`toTarget`), `background` `transparent`|`#RRGGBB`, `environment` `studio`|`none`, `toneMappingExposure` 0.1..4 (default 1; the panel's tone mapping, separate from scene `grade.exposure`), and up to 8 lights (`ambient`/`hemisphere`/`directional`/`point`/`spot`). Object `position`/`scale`/`toPosition`/`toScale` are 3D; `rotation`/`toRotation` are radians, while 2D layer rotation, gradient angle and orbit angles are degrees. Model clips accept `clipName`, `clipSpeed`, `clipOffset` in seconds, `clipLoop`, `normalizeHeight`; speed commands recalculate `clipSpeed`/`clipOffset`, so preserve the returned values, not the originals.

Any of these fields puts the whole film on the GPU path, including ordinary scenes: Cutfac Desktop renders every segment with WebGPU and encodes H.264 with WebCodecs, with one continuous AAC track on the existing audio path; no whole-film 512 MiB limit applies. Browsers without WebGPU cannot preview these scenes. Full exports and requested ranges are split at scene and visible-layer boundaries and about 3 seconds at the normal rate, keeping each encoded chunk within a strict 32 MiB limit and retrying smaller chunks if needed; single-frame stills are not split and follow the same compatibility and reuse checks. Reuse is limited to verified compatible pictures whose dependencies match across edits, reorders and takes, within the same cache budget. A frame fits at most 8 visible 3D layers (4096×4096 panel pixels combined, 32 GLBs combined). Keep layer/object IDs and styles stable on partial edits.

Use the same MCP `render` for CPU and GPU films. For GPU films `compose` may return `desktopRender`: true means a Desktop bridge is connected and authorized for this item, not a hardware guarantee. Cutfac Desktop must be running on macOS under the same OS user with the same canonical workspace open. Render as the owning agent during the run (only public board export/download is blocked), or from a terminal with no conflicting live run. No direct bridge access or extra permissions needed.

If Desktop is unavailable, ask to open that workspace in Cutfac Desktop on the same Mac. If access expired, check the workspace and run ownership, then reread `compose` before retrying. If WebGPU or H.264 encoding is unavailable, suggest a compatible Mac or ask before removing GPU effects. Keep the draft, explain the blocker and leave unfulfilled requests open.

Beyond the `compose` schema:

- Use an unused output filename; keep sources immutable in the item, never output as input. `references/` holds only what the user added (or `add_video_reference` downloaded): never write into it; keep files you make (generated sound, scripts, intermediate media) in another item folder such as `sound/`. Baked-in titles need editing footage or original code.
- Video sound plays by default; layers stack back to front; `text` uses the bundled bold face with explicit lines.
- Render only the exact live revision. `render({id, composition: revision, range: {from: n, until: n+1}, focus: n})` makes a one-frame review MP4; extend `until` for a clip. Frames are global `[from, until)`, `focus` optional. On success pass `output` to `review_media` as `file` with clip-relative seconds (`times: [0]`, `transitions: []` for a still). Ranges never publish a master; skip `verify_item` for them.
- Save each take with `compose` then `save_variant` before editing again. Its optional `revision` defaults to your last `compose` revision; reread on conflict. Compare matching clips rendered while each take is live. Picking or restoring a take makes it live; reread `compose` before rendering it.
- Only for a user-requested final MP4 call `render({id, composition: revision, publish: true})`. This writes the local master, not a social post. Required for full GPU renders; older CPU calls can omit `publish`. Never combine `publish: true` with `range`. After success run `check_style_frames` for approved production artwork, `verify_item` and `review_media` on the final file.
- For any render, while `status` is `running`, repeat `render({id})` to wait up to 40 seconds each time. Report `revision`, `digest`, `mixed` and `reuse` (encoded/reused frames) when returned. Don't claim delivery until the requested output succeeds and passes its checks.
- For the middle of an animated title keep its original interval in `motion: {from, until}` on each piece, limited by each piece's `from`/`until`, with different IDs; across a cut use matching text, same ID and `linked: true` on adjoining scenes; keep unrelated layers intact.

## Import a template from a link

Turn a post, repo or skill the user shares into a format the board can list, check and make items with. During a board import you can only read until the user presses Allow there; follow its messages about where to install and what's left to the user.

1. Read the link: post, repo README, skill's `SKILL.md`, license; if unreadable, ask for it, don't guess.
2. Map it: structure (hook, beats, pacing) into `hookRules`/`structure`/`checklist`; styles or prompts into an input choice per style (prompt in its `files`); tools/skills into `skills`/`requires`/`render`. For non-video/image output (web page, sketch, 3D scene), say in the README how to capture a clip and add what that needs to `requires`. A pack/kit is one format if items differ only in look (choice per look), else one each; install a shared skill once, list it in each format's `skills`.
3. List needed skills, packages and programs with source, purpose and license; ask before installing and show any install script first. Install skills under `.agents/skills/<name>/`; the board import copies new skills to `.claude/skills/<name>/`, else copy there too. Copy files byte for byte with `git clone` or `curl` on the raw URL, never `npx skills add` or a summarizing fetch tool — or say so and ask. Claude Code board edits ask before disallowed programs (such as `uv`); Always allow keeps the rule, so templates need none.
4. `save_format` with the format fields: `skills` take name/source, `requires` program names only, `inputs`, `source` (`url`/`author`/`license`); anything else goes under `metadata` (unknown keys drop).
5. Write in the returned folder: `README.md` (step by step for an agent that never saw the link), choice files, previews made with the template or licensed for reuse; keep the LICENSE of code copied into `template/`.
6. `check_format`; fix every listed problem until `ready`; leave an unfixable one (declined program, account) listed and say why. Then tell the user what the template makes, what you installed, the license, and offer a first item.

Never write API keys or tokens into the format; they stay in the user's environment.

## Make a template from the brief

When no template exists, or the user asks for one that fits them, make one for the person the brief describes:

1. Read the brief and `about.md`: `purpose`, `platforms`, and the user's own words.
2. With a reference (skill, starter kit, finished video), take what it needs as in "Import a template from a link" steps 1–3; else start from what you know and the brief.
3. Fit `aspects` and `duration` to the platforms.
4. Ask only what you cannot settle reasonably (e.g. which product to promote): one question at a time, two or three likely answers, few total; default the rest.
5. Save, write and check as in "Import a template from a link" steps 4–6; list in the README what you settled without asking so the user can change it.
6. Tell the user what the template makes and what you settled, a few words each.

## Plan a video

A user can start with no topic, link, script or direct request. In an empty workspace suggest self-contained subjects immediately; use learned material and attachments; separate evidence from creative assumptions.

For direct changes to an existing book, call `get_planning({ id })`. Pass `ifMatch: { owner, planning: revision }` from its top-level fields on each write. `update_planning` takes one `change`: draft or checkpoint with the base version ID and `expected` draft token (null if absent), fork a version into a new `row`, or edit the canvas. To turn a live film into a storyboard, use `create_film_row` with the production request ID, `get_item.revisions.film` as `revision`, and one shot per scene in order with an absolute frame. Use the returned book and revision next.

Check `list_open_feedback` or `get_item` and use its saved snapshot even over a newer draft. Leave files alone while planning except requested color artwork. `resolve_feedback` takes a short resolution and one `planning` result.

- `ideas`: vary the openings and payoffs. For each idea, give `why` (your read of why viewers would stay), `basis` (what it takes from the material, citing each source; omit if it uses none) and a practical `approach` (an original treatment you can make from scratch). Return one top-level `recommendation` for the set: a 1-based `number` and a `reason` tied to the brief or material.
- `outline`: one complete script; keep the chosen approach, separate dialogue, captions and silent actions, describe sound or intentional silence.
- `board`: `concepts` (storyboard in shot order; lengths in seconds).
- `storyboard.styleFrames`: still artwork for selected shots only — new PNG/WebP/JPEG layers in `artwork/<feedbackId>/` under the item folder. Return `frames`: per shot, number, width, height, background and image layers in drawing order (`id`, item-relative `src`, optional center `x`/`y`; omit size/position for full-canvas images). Reuse pinned `src` paths from the approved board for shared content; keep text separate; leave the film and earlier artwork untouched.
- Other `storyboard.selected`: send `changes` — one complete shot per selected number, same shot IDs, others omitted. A region uses fractions of that sketch. For several options ("두 가지 안", "options") use `alternatives` (2–4 entries; 2 if unclear): short user-language `title` + complete `changes` for the same numbers, all distinct. Redrawing a cut (`visual`/`sketch`/`drawing`) drops its old color frame, so give each alternative its own `sketch`/`drawing`; never both. Each option is its own row below the source.
- For composition ("구도 잡아 줘"), give the shot `figures` in frame fractions (0–1, x right, y down; rect/ellipse/text `x,y` = top-left corner). Give each an `id` and `kind`: rect/ellipse for subjects, arrow/line for movement, text for short labels. Arrow ends `{x,y,to?}` can target a rect, ellipse or text in the same cut. Use these as framing guides, never as film layers.
- Optional figure styles: `color` ink|grey|red|orange|yellow|green|blue|violet, `size` s|m|l|xl, rect/ellipse `fill` none|semi|solid. Arrow/line `bend` is the sideways offset at the midpoint (fraction of frame width in a cut, canvas units on the board); positive bends left from start to end.
- `storyboard.figures` selects figure ids within one cut. In `changes` or each alternative, send that shot’s whole `figures` list, preserving unrelated figures. Omit it for text edits to keep the sketch; `[]` clears it. Figures alone never drop a color frame.
- A cut with `still` (from a row of the current video) has the film scene id and shows the scene now; it is reference, not artwork to copy. Changing a cut drops its `still`; nothing changes until the user applies picked cuts.
- `auto`/`conversation`: choose the result that fits the request; only produce media on an explicit production request.

With `canvas`, read its selection views (`list_open_feedback`, `get_item.canvas`) first. Stay in the selection: tidying several items or a row changes only positions, sizes and groups — no note/cut text, removals or added notes unless a label/title/heading is asked; one selected note or loose cut with a text-like request rewrites in place without moving/resizing. Explicit wording wins. Repeating a request must converge: move or rewrite an existing same-purpose note or figure near the selection instead of adding another; a tidy layout needs no ops. Change only selected items unless adding notes or figures; an empty selection is the whole canvas (tidying defaults to arranging unless text edits are asked). Keep items at least 24 units apart. Send `canvas: {ops}` in one `resolve_feedback` call; its schema documents each op and fields. Check `canvas.skipped` and name each skipped op with its reason (already there, or changed since asking). If nothing should change (e.g. a question), omit `canvas` and answer in the resolution; omit `planning` if only arranging.

Draw with `{op:"add",figure:{kind,id?,...}}` in canvas units. Bind arrow ends with `{to:itemId}` or `{to:{row,cut}}` (shot id), even to unselected items or figures added earlier in the same call. Bound arrows follow their targets. Edit figures in place with `move`, `resize`, `write`, `style`, `connect` or `remove`.

For `produce`, use the supplied working material (`creative`). Ignore other planning versions, ideas the user didn't pick and canvas notes not selected for this request. Selected shots override the earlier script. For a full editable film pass the production `feedbackId` with `film` to `compose`; use each shot ID as its scene ID (selectable from the approved plan after edits), its `frame` canvas size and image layers, and keep IDs, paths and order when animating. `compose` inserts an omitted frame stack given the production `feedbackId`. If a final MP4 was requested, render it with `publish: true` even when resuming a saved film without a current master. For approved artwork call `check_style_frames` with that `feedbackId` on the current master and fix what it reports before resolving; a `note` covers intended motion, not a changed cut — restore a shot reported changed as one continuous scene. A review clip cannot stand in for a required master; clarify delivery if needed.

A `produce` request with `creative.adopt: {shots, revision}` applies only those cuts (preview already checked). Read the live film first (`compose` with id, no film); rebuild only scenes whose ids are in `adopt.shots` to match the cuts (visual, line, purpose, seconds); keep every other scene, music, audio, width, height, fps, scene ids and order — `compose` refuses anything else. Compose the whole film with `film` and that `feedbackId` (patches/commands refused while open), render, review the changed range, run `check_style_frames` if adopted cuts have style frames, then resolve. If `compose` says the video changed since the user checked, resolve and say the cuts need rechecking.

## References in an item's chat

The board's video and selection give each message context. Only change the cut when the user asks for an edit; a download, question or comparison leaves media and code untouched. Reference files show separately.

`get_item` lists what's available, not what to use. Use only files and links the user attached or named in this request or an earlier request it builds on.

To add an existing local regular file, use `import_local_media({ id, source, target, ifMatch: { owner } })` with an absolute source path, not a symlink. Choose `media` for an item video or image, `references` for source material. Use the returned `path`; names may change.

Other workspace videos attached to a request are live, read-only references, not snapshots. Find them by message ID in `pointerDetails`. Read only what this request needs, using the given paths or `compose` and `get_item` with the reference ID alone. Never edit, render or export a referenced video, or carry it into later requests. Report a missing or replaced source instead of substituting another video. Videos kept on an item (`kept` in `get_item`) come with every run on it; the user manages that list on the board, so read them and never edit them or the list.

For an attached `part`, start with its saved `excerpt` (scenes as composition JSON, assets relative to the source folder) and `frame` when present. They show what the user saw when sending. `part.shot` names storyboard cuts of the other video; read their intent, lines and style frames with `get_item` on that video. A part with no timecode or box is the whole saved version the user picked. `part.now` gives the current position in seconds, `gone` or `unknown`. If the source is missing or replaced, use only the saved files.

To download a video call `add_video_reference`; keep its `references/` path even when the user wants to see it. Never create another item or replace the cut to show a reference; explain a failed download. A download alone skips render and review; once saved resolve with `resolve_feedback` and tell the user where it is.

## Handle feedback

For requested edits: `list_open_feedback` → fix each comment (timecodes are seconds into the named media) → review the changed part as above (`verify_item` only for finished files) → `resolve_feedback` with a one-line summary. Only the user marks items `done`/`archived`. `waiting` requests, or ones with a `run` running, belong to the board's agent in turn; leave them unless asked.

An edit request points at a range (`timecode` to `end`), a box (`region`), or both, with `context` files. Open the frame before changing anything. Write over the same media name, never touch `before.*`; the user compares and keeps or rolls back. Change only the selected part unless asked; end with a plain summary for non-editors. Resolve once complete; when you need the user's answer first, ask in your reply and leave the request open (their next request is the answer). In replies name parts by time and screen content, never ids or `clip.mp4`, `frame.png`, `before.*`.

Board drops or pastes stay in the item's `references/` folder (folders keep structure). Open the request's `attachments`. Never change or delete reference files. A template's logo or font goes in the format folder, its path added to `references` via `save_format` with the rest of `format.yaml` unchanged.

A request with `variants.wanted` asks for that many distinct versions to compare side by side, each starting from the same original. For a live film `compose` the latest revision then `save_variant`; for a file renderer `render` the same media filename with a different `label` per take. Check each and `save_variant` it with a short label; reusing a label replaces it. Resolve once after the last take; the original stays until the user picks one. Offer versions when the request leaves a real choice of look or pacing.

When the user decides, pass `item`, `feedbackId` and `ifMatch: { owner, item, film }` on writes. Use `pick_variant` with `variantId` from `variants.saved` for a whole take, or `restore_edit` to roll back the request. For part of a take, call `preview_variant_merge` with the take ID and global frame range `[from, until)`. Preview again with `choices` (item ID → `mine` or `theirs`) and optional `split`. Only when `ready`, repeat those inputs with the preview's top-level `revision` in `merge_variant`. Preview again on conflict; reread `compose` after any decision.

## Rights

Record the provenance of music, footage, and fonts in the item's `notes`. Audio that is cleared to
use inside a platform is not necessarily licensed for embedding in an uploaded file.
