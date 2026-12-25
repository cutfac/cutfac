# Templates

## Snapshot (009339e7d4)

Blood `0.0.22` port in progress, not parity with the pre-port contract below. For install, build,
and run, see [Quick start](../README.md#quick-start); use a fresh copy or disposable workspace until proven.

- `formats/<id>/format.yaml` is read for `title` (default: folder id) and `description` (default:
  empty); `description` is the prototype field, not the pre-port `summary`.
- `cutfac formats [--workspace DIR]` lists formats; `cutfac studio [--workspace DIR]` opens the
  native GPU studio (its Formats tab lists formats and learned sources, with no import flow);
  `cutfac mcp [--workspace DIR]` exposes `list_formats`, `get_format`, and `check_format` over
  stdio (`save_format` is absent); `cutfac serve [--workspace DIR]` is a local HTTP API, not a board.
- `get_format` returns `id`, `title`, `description`, `abs_dir`, `has_readme`, `has_template`, and
  `previews`; `has_template` accepts `template`, `template.yaml`, `composition.json`, or `src`.
- `check_format` returns `id`, `ready`, and `issues` and checks exactly four conditions:
  `formats/<id>/format.yaml` exists (`"format.yaml is missing"`); trimmed `description` is
  non-empty (`"format description is empty"`); `README.md` or `readme.md` exists
  (`"README.md is missing"`); a template is present (`"template is missing"`). It does not check
  paths, choice files, skills, or `PATH` programs.
- `cutfac render <item_id> [--workspace DIR] [--output FILE]` ignores a format's `render` command
  and runs `ffmpeg -y` with black `lavfi` (`color=c=black`) to write a placeholder H.264/MP4 from
  `items/<id>/composition.json` at its `fps`. **It silently overwrites** the output (default
  `[9x16] video.mp4`) with black frames and has no auto undo; pass a new, unused `--output`
  filename in a disposable workspace copy. Zero width/height use 1080/1920 respectively;
  nonpositive duration uses 1s. `ffmpeg` must be on `PATH` (this placeholder invokes only
  `ffmpeg`; `ffprobe` is for probing); the pre-port preview and scene protocols are not
  implemented.

## Pre-port reference contract (680c47787e)

This is the pre-port contract from commit `680c47787e`, not a description of the snapshot above.

A template is a reusable way of making posts: a talking-head hook, a carousel layout, or a
generated art clip that comes with its own Agent Skill. The board calls them templates; the files,
the CLI and the MCP tools call them formats.

Cutfac does not import templates itself. It defines the folder a template lives in, and
`check_format` says what a template still lacks. Your agent does the rest: given a post, a repo or a
skill ("read this link and make it usable here"), it writes the folder, installs what it needs once
you allow it, and runs `check_format` until the template is ready. The board can run your agent on
a link for you, but Cutfac itself never downloads or installs anything.

### Folder

```
formats/<id>/
  format.yaml    the spec (required)
  README.md      how to make an item with it, written for the agent (optional)
  previews/      images or clips that show each choice (optional)
  styles/        files the agent reads for a choice; any folder name works (optional)
  template/      code that `render` runs (optional)
```

`<id>` is the folder name; `save_format` makes one from the title when it is not given. Every path
in `format.yaml` is relative to the template folder and may not leave it.

### format.yaml

Only `title` is required.

| Field          | Default  | Meaning                                                         |
| -------------- | -------- | --------------------------------------------------------------- |
| `title`        |          | Name shown on the board                                         |
| `summary`      | `""`     | One line on what the template makes                             |
| `references`   | `[]`     | Ids of the learned videos it was distilled from                 |
| `aspects`      | `[9x16]` | Any of `9x16`, `4x5`, `3x4`, `1x1`, `16x9`                      |
| `duration`     |          | `{ min, max }` in seconds                                       |
| `fps`          |          | Frame rate the media should have                                |
| `requireAudio` | `true`   | Whether every video needs an audio track                        |
| `hookRules`    | `[]`     | Rules for the first seconds                                     |
| `structure`    | `[]`     | The beats, in order                                             |
| `checklist`    | `[]`     | What to check before review                                     |
| `render`       |          | Command that renders one item, run from the workspace root      |
| `source`       |          | `{ url, author, license }`: where the template came from        |
| `skills`       | `[]`     | Agent Skills the template is made with: `{ name, source }`      |
| `requires`     | `[]`     | Programs that must be on `PATH`, by name only, such as `ffmpeg` |
| `inputs`       | `[]`     | What to decide when an item is made (below)                     |
| `metadata`     |          | Anything else; Cutfac keeps it and never reads it               |

### Inputs

An input is one decision per item, such as a style or a hook line.

| Field         | Default | Meaning                                                                        |
| ------------- | ------- | ------------------------------------------------------------------------------ |
| `id`          |         | Letters, digits, `-` and `_`                                                   |
| `title`       |         | Label in the new item dialog                                                   |
| `description` |         | Help under the label                                                           |
| `choices`     | `[]`    | Options to pick from; without them the input is free text                      |
| `default`     |         | Used when the item gives no value; one of the choice ids, if there are choices |
| `required`    | `false` | An item cannot be made without a value or a default                            |

A choice has an `id`, a `title`, an optional `summary`, an optional `preview` (an image or clip
that shows it) and `files` the agent reads when an item picks it, such as a style prompt.

The values an item was made with are stored in its `item.yaml` under `inputs`, with defaults filled
in. `create_item` rejects unknown inputs, values that are not one of the choices, and missing
required ones.

### Skills and programs

- A skill is an [Agent Skill](https://agentskills.io) folder with a `SKILL.md`. The check looks for
  it in the workspace at `.agents/skills/<name>/` (Codex) and `.claude/skills/<name>/` (Claude
  Code). Install it in `.agents/skills/` and copy it to `.claude/skills/` so either agent finds it;
  an import run from the board makes that copy itself. `name` is the folder name, lowercase words
  joined by hyphens; `source` says where to get it.
- `requires` lists programs the template runs. The check only looks them up on `PATH`.
- A board edit by Claude Code asks the user on the board before it runs a program their settings
  don't allow, such as a template's `uv`, as Claude Code asks in a terminal. Always allow keeps the
  rule it offers. A rule in `permissions.allow` of the workspace's `.claude/settings.json`, such as
  `{ "permissions": { "allow": ["Bash(uv:*)"] } }`, spares the question; Setup lists such rules,
  and Claude runs with them once the user trusts the workspace. Codex runs work in Codex's own
  sandbox and need no rule.

When the board sends an edit request, the prompt points the agent at the template's `format.yaml`,
`README.md`, the `SKILL.md` of each skill, and the files of each choice the item picked. If the
template is not ready, the agent is told to stop and say what is missing rather than work around
it.

### Extending

Keys the spec does not know are dropped when the template is saved. Put your own under `metadata`,
for example `metadata: { model: flux-dev, seed: 7 }`, and read them from your skill or `render`
command. New fields that more than one template needs belong in the spec instead; open an issue.

### Checking

`check_format` (MCP), `GET /api/formats/status` (HTTP) and the Templates page all report the same
problems:

| Kind      | Meaning                                                                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec`    | `format.yaml` does not read, or a value cannot work: a bad id, a default that is not a choice, a path outside the folder, `duration.min` above `max` |
| `skill`   | A skill is in neither skill folder                                                                                                                   |
| `program` | A program is not on `PATH`                                                                                                                           |
| `file`    | A preview or choice file is missing                                                                                                                  |

A template is ready when there are no problems. The board still lists templates that are not
ready, with a prompt to copy for your agent to finish them.

### Example

A template built around a third-party skill that animates still artwork:

```yaml
title: Art motion
summary: Still artwork brought to life with a generated camera move.
aspects: [16x9, 9x16]
duration: { min: 6, max: 12 }
requireAudio: false
source:
  url: https://example.com/art-motion
  author: Example Studio
  license: MIT
skills:
  - name: art-motion
    source: https://github.com/example/art-motion
requires: [uv, ffmpeg]
inputs:
  - id: style
    title: Style
    required: true
    choices:
      - id: ink
        title: Ink wash
        preview: previews/ink.png
        files: [styles/ink.md]
      - id: neon
        title: Neon
        preview: previews/neon.mp4
        files: [styles/neon.md]
  - id: subject
    title: Subject
    description: What the artwork shows.
checklist:
  - The motion never warps the subject's face or hands.
metadata:
  model: example-motion-v2
```

### Rendering

`render` and the code in `template/` are up to the template. Agents review and fix the result one
frame at a time, so a template works best when each frame depends only on what it is told:

- **Seekable.** Any frame renders on its own, without playing the ones before it. `review_media`
  and board edits look at single frames and short ranges.
- **No hidden clock.** Motion follows the frame's time, not wall-clock time, timers or what an
  earlier frame left behind.
- **Seeded.** Anything random takes a seed from the item's inputs, so a rerender looks the same.
- **Everything on disk.** A frame is a function of its time, the item's shot list, its assets, the
  template's style and the seed. Nothing else changes the picture.

Then a fix in one beat changes only that beat, and the agent can check it by rendering a frame.

#### Live preview

The editor shows the first video's `shotlist.md` as you work. Start each shot on a new line
with its time, such as `0:03 The room fills with light`. If you have a still from the draft,
put it in the item's `frames/preview.jpg` (up to 1 MiB). Keep unfinished video files under a
dot-prefixed name and rename them when complete.

The `render` tool sets `CUTFAC_PREVIEW=1`. If the renderer already has JPEG frames, it can
print `CutfacPreview ` and the base64 of one complete JPEG on a single line of stdout about
once per wall-clock second. Skip frames over 1 MiB and keep the original frame going to the
encoder. The board uses the latest image and drops it when rendering ends. Renderers without
images can still report progress with lines such as `Rendered 45/180` and `Encoded 90/180`.

#### Editing scenes during a render

For a video with independent shots, pass the final MP4 name as `output` to the `render` tool
and give it 2–32 scenes in playback order. Each scene has a `title` and a `duration` in seconds.
For example, a five-second video could use this excerpt:

```json
{
  "scenes": [
    { "title": "Opening", "duration": 2 },
    { "title": "Demo", "duration": 3 }
  ]
}
```

To reuse a browser or 3D scene, read `CUTFAC_SCENES` once. The JSON array lists the remaining
shots with `index` (starting at 1), `title`, `start` and `duration` (seconds), and an absolute
`output` path. Sample the original timeline over each interval, including its audio. Write
a self-contained MP4 starting at zero. After closing each file, print `CutfacScene 1` with
its actual index on a line of stdout and flush it. Report shots in playback order.

A command that produces one shot per invocation can read `CUTFAC_SCENE_INDEX`,
`CUTFAC_SCENE_START`, `CUTFAC_SCENE_DURATION` and `CUTFAC_SCENE_OUTPUT` instead. Cutfac
publishes that shot when the command exits successfully and runs it again for the next one.
Use the same H.264 frame size, frame rate, time base, pixel format and AAC audio settings
throughout. Omit `scenes` for a command that only renders the whole video.

As each scene finishes, it opens for editing on its own timeline. Cutfac assembles the first
cut from the original scenes. The user can apply their changes to the full video when ready.
After a failure, retry the same scene list and output to keep completed work. For a request
on a single scene, edit only its `clip.mp4` with the scene's own item ID and local times.

### Style

A template with a look keeps it in files the agent reads, such as `styles/<choice>.md` for each
choice or the README for one look:

- the palette as hex values, and what each color is for;
- type: families, weights, and sizes as a share of the frame height;
- motion: easing and duration for each kind of object (text, app captures, backgrounds), and what
  never moves;
- the generic defaults it must not fall back on, such as a stock font or a centered title that
  fades in.

Put the checks that follow from the style in `checklist`; the agent goes through them when it
reviews the frames.

### Bringing one in from a link

On the Templates page, "Add from link" takes a link and runs your agent on it, Claude Code or
Codex. The import opens as a chat. You see what the agent does and answer its questions in Cutfac.
Codex gets the conversation so far with each turn, keeping the chat out of its sidebar.
"Copy prompt" hands the same request to an agent you run yourself instead.

The board holds the line on consent, not the agent:

1. **Reading.** The first run can only read the link, the web and the workspace. Claude Code gets
   read tools only, and Codex runs in its read-only sandbox; neither can call the MCP tools that
   write. Claude Code also cannot read files outside the workspace, credentials such as `~/.ssh`, or
   the workspace's `.env` files. Codex's read-only sandbox stops writes, not reads, so its shell can
   read any file your user can. The agent ends with what the template makes, every skill, package
   and program it needs (where it comes from, what it is for, its license, and the command that
   installs it), and the files it will write.
2. **Allow.** Nothing is installed until you press Allow. You can ask about it first; the agent
   still cannot write.
3. **Installing.** After Allow the agent fetches skills as they are published into
   `.agents/skills/<name>/`, writes the template, and checks it. Claude Code may run only commands
   that fetch and move files (`git clone`, `curl`, `cp`, `mv`, `mkdir`, `unzip`, `tar`), and they
   run in its sandbox: they write only in the workspace, never its `.claude` settings, skills or
   hooks, and reach only the link's host and code hosts such as GitHub, without credentials such as
   API keys in their environment. A refused download comes back to you as a command to run yourself.
   Codex runs in its workspace-write sandbox with network access, which keeps its writes in the
   workspace but lets its shell reach any host and run what it fetched. Programs and system packages
   stay yours to install: the agent gives you the exact commands and lists them in the template's
   `requires`.
4. **Done.** The board copies each new skill to `.claude/skills/` too, so both agents find it, and
   the chat lists the templates and skills the import added.

A link that carries a login or a token (`user:pass@`, `?token=`, an API key) is turned away before
any agent sees it, and `save_format` refuses to keep one in a template's `source` or `skills`: share
the public link instead. Only the workspace's own MCP server is loaded for an import, so your other
servers cannot act for it. Each import is saved in `.cutfac/imports/<id>.yaml`. A run cut off by a
restart shows as stopped, and "Try again" picks it up.

The steps the agent follows are in the workspace's `cutfac` skill under "Import a template
from a link". In short:

1. Read the link and decide what kind of template it is.
2. List every skill, package and program it needs and what each is for, and install them only after
   you agree. Files are copied as they are, never retyped from a summary.
3. Call `save_format`, then write the README, previews and choice files into the folder it returns.
4. Call `check_format` and fix what it lists until the template is ready.

A link can hold several templates, such as a pack of styles or a kit of layouts. Variants that
share a structure and differ only in look become one template with a choice per look; ones that
differ in structure or aspects become one template each. A skill they share is installed
once and listed in each template's `skills`, and each template's `source` points at the same link.

### Rights

Record where a template came from in `source`, and keep its license. A license on a skill or prompt
does not cover the example media in the post that shared it: make previews with the template
itself, or use ones the author licensed for reuse. The rules for footage, music and fonts in items
still apply.
