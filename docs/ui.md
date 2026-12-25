# Board UI

## Current Blood port

This checkout is a Blood 0.0.22 port in progress, not parity with the pre-port product. At snapshot `009339e7d4`,
the native studio opens six tabs (Board, Editor, Storyboard, Timeline, Formats, Brief) in a desktop window, not a web
board; controls may only update memory rather than workspace files. Package membership can vary; see
[`packages/ui`](../packages/ui/) and [`packages/cli`](../packages/cli/). Build/run steps and snapshot caveats are in
[`README.md` Quick start](../README.md#quick-start); use fresh workspaces or copies only. The pre-port workflows
below are not implemented here yet.

## Pre-port reference contract (680c47787e)

Historical pre-port contract preserved for porting; not this port's behavior. Paths and implementation notes below
refer only to the `680c47787e` tree.

The board runs as a Mac app first, so it follows desktop conventions where the web's habits differ.

## Text selection

Native apps don't let a drag highlight their own words. A button, a sidebar row or a heading is
something you click, not something you copy, and a highlight across it reads as a web page. What
people read and might paste somewhere else does select: a message, an error, a path.

The test for any text is whether someone would paste it into another app: a bug report, a chat, a
terminal, a search box. If they would, it selects. If not, it doesn't.

| Selects                                                                               | Doesn't select                                                                                    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Chat messages, both the user's and the agent's, and the steps an agent run reports    | The sidebar, the title bar, toolbars, tabs and menus                                              |
| Guides and other long text: Learn, a template's details, a video's checks and details | Labels on buttons, badges, toggles and menu items                                                 |
| Errors, warnings and alert details                                                    | Page titles, field labels and column headers                                                      |
| Paths, links, IDs, timecodes and commands shown as values in a detail view            | Cards, rows and tiles that open, select or drag on click (board cards, the gallery, the timeline) |
| Empty states and hints that carry a command or a path to copy                         | Placeholders, decorative text and counts that only label something                                |
| Text fields, always                                                                   |                                                                                                   |

How it is built:

- `body` is `select-none` (`web/src/styles.css`), so new UI starts out as chrome.
- Content opts back in by wrapping what holds it (the message list, the guide, the checks panel)
  in `<SelectionArea>` (`web/src/components/selection-area.tsx`), not each line, so it selects like
  a document, its own headings included. To make an existing element the area instead of adding a
  `div`, pass it as `render`: `<SelectionArea render={<Card />}>`. Keep it off anything that acts
  on a click or a drag: a double-click there should open the thing, not highlight a word.
- Alerts, dialog descriptions and toasts opt in themselves with the `select-text` class
  (`web/src/components/ui/`), since they carry errors and often render outside any page.
- Controls inside a selectable region stay unselectable. The shared buttons, badges and menu items
  already are.
- Inputs, text areas and contenteditable elements always select and edit; they need nothing.
- The pointer stays an arrow over chrome. Chromium shows the text cursor only over text that
  selects, so the cursor itself tells people what they can copy.
- Select All in a text field takes that field. Anywhere else it takes the selectable text on screen
  and leaves the chrome out. It isn't scoped to one region: Chromium lacks `user-select: contain`,
  and that alone isn't worth a script.
- When text is useful to copy but sits in something that acts on a click, such as a file name on a
  card, offer Copy in its menu instead of making it selectable.

`user-select: none` only changes how the board feels. It doesn't protect anything: the text is
still in the page.

Sources:

- Apple, Human Interface Guidelines, [Labels](https://developer.apple.com/design/human-interface-guidelines/labels):
  make useful label text, such as an error message or an address, selectable.
- Microsoft, [Selecting text and images](https://learn.microsoft.com/en-us/windows/apps/develop/input/guidelines-for-textselection):
  buttons, labels and logos don't select; text in content controls does.
- VS Code's workbench CSS ([style.css](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/browser/media/style.css)):
  the body is unselectable, and hovers, notifications, dialog details and chat opt back in.
- Evil Martians, [How to make absolutely any app look like a macOS app](https://evilmartians.com/chronicles/how-to-make-absolutely-any-app-look-like-a-macos-app):
  anything people might want to select should select, and nothing else.
- Electron, [Custom window interactions](https://www.electronjs.org/docs/latest/tutorial/custom-window-interactions):
  window drag regions conflict with text selection.
- MDN, [user-select](https://developer.mozilla.org/en-US/docs/Web/CSS/user-select): how `auto`
  inherits `none` from its parent and how an explicit `text` opts back in.

## Cursor and hover

Native apps keep the arrow over what you click: a button, a tab, a sidebar row, a menu item, a card.
The hand means one thing there, a link to a page or a document, usually set in text. A hand over
every button reads as a web page.

So the cursor doesn't tell people what they can click; the hover does. Everything that acts on a
click changes when the pointer reaches it. The cursor changes only where the pointer does something
other than click: drag a thing, select text, aim at a spot, resize an edge.

| Cursor              | Over                                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Arrow               | Buttons, toggles, tabs, menu items, sidebar rows, the cards and tiles that open on a click, and links outside of prose |
| Hand                | Links inside prose (`.typeset`: chat messages, guides), and that prose's disclosure toggles                            |
| Text                | Text that selects, text fields, and the timeline, where a drag marks a range                                           |
| Crosshair           | The stage, where a drag marks a spot in the frame                                                                      |
| Grab, then grabbing | What moves with a drag: board cards, the editor's panel grips, a drawer's handle                                       |
| Resize              | Edges that resize, such as the sidebar's                                                                               |
| Zoom in             | An image that opens full size, such as a check's sheet of frames                                                       |
| Not allowed         | Disabled fields. A disabled button fades instead and lets the pointer through.                                         |

How it is built:

- `a` is `cursor: default` (`web/src/styles.css`), and `web/src/typeset.css` gives links in prose
  their hand back. Tailwind v4 already leaves buttons on the arrow. Don't add `cursor-pointer`.
- The shared controls in `web/src/components/ui/` already change on hover: buttons, sidebar rows,
  menu items. Build with them and the hover comes along.
- Something clickable built by hand, such as a card or a tile, tints with `bg-muted/50`, the ghost
  button's hover. Cards and tiles also lift with `shadow-md`.
- The same tint shows under keyboard focus (`focus-visible:`, or `has-focus-visible:` when the focus
  lands on a link inside) and while the thing's menu is open (`data-popup-open:`). The keyboard and
  a right click then show what the pointer would.
- A component from `web/src/components/ui/` owns its colors, and the lint rejects a tint passed to
  it. Tint a plain wrapper instead: the gallery tile's wrapper reaches 8px past the tile, and the
  board card's wrapper tints the card inside it with `hover:*:bg-muted/50`.
- Where a special cursor already names what a click does, it can stand in for the tint, as the zoom
  cursor does on a check's image.

Sources:

- Apple, Human Interface Guidelines, [Pointing devices](https://developer.apple.com/design/human-interface-guidelines/pointing-devices):
  on macOS the pointing hand means the content under it links to a webpage, a document or another
  item.
- Microsoft, [Mouse and pointers](https://learn.microsoft.com/en-us/windows/win32/uxguide/inter-mouse):
  the hand is for text and graphic links only. Command buttons don't need it, and secondary
  controls may show that they're clickable on hover.
- Tailwind CSS, [Upgrade guide](https://tailwindcss.com/docs/upgrade-guide#buttons-use-the-default-cursor):
  v4 moved buttons to the default cursor, as the browser has it.
- Radix Themes, [Cursors](https://www.radix-ui.com/themes/docs/theme/cursors): controls that don't
  link to another page keep the arrow by default; disabled ones get an explicit disabled cursor.
- Adam Silver, [Buttons shouldn't have a hand cursor](https://adamsilver.io/blog/buttons-shouldnt-have-a-hand-cursor/):
  the hand marks links, and a button already looks clickable.

## Color

The board is gray, with one color: the gold of the logo, `brand` in `web/src/styles.css`. Because
nothing else is colored, gold always means "this is for you": do it, or look at it.

- **Gold (`brand`)**: the primary action (a default `Button`: send, save, create, keep), what the
  user marked on the video (`selection`, an alias of `brand`), and what waits for them (a request
  that needs an answer, a video to review, versions to pick from). Keep to one gold button per
  screen or dialog; the other buttons are `outline`, `secondary` or `ghost`. Rows that each offer
  the same first step, such as connecting each agent in Settings, may each have theirs. A control
  that is used over and over, such as play, is not the primary action.
- **Gray when it can't run**: a primary action that can't run yet goes gray (`muted`), so a gold
  button is always one to press.
- **Gray**: everything else, including the agent at work. Work in progress pulses or spins in
  `muted-foreground`; it turns gold only when the result is the user's to look at.
- **Red (`destructive`)**: failures and deleting, nothing else.
- **Blue (`dock`)**: where a section being dragged can go. It shows only during the drag.

`primary` stays near-black (near-white in dark mode) for the small controls that use it, such as
switches, progress and badges, so they don't compete with the gold.

## Shape

Shapes follow the Codex app and Aside. Buttons, select triggers, toggles and segmented controls are
softly squared (`rounded-2xl`), as their settings draw them. Only what sits among the chat is round:
the composer's buttons and the chat's chips are pills (`Button pill`), and its icon buttons are
circles. Fields stay softly squared, and cards and panels keep their larger radius.

Radii come in a few steps: controls, rows, thumbnails and code blocks inside a panel are
`rounded-2xl`; the stage and large previews take a card's `rounded-3xl`; the chat's cards are the
round 16px squircle. An inner frame is a fill (`bg-muted`), not a ring or a shadow. A ring marks only
what is picked or focused, and numbers that change in place are `tabular-nums`.

Tabs and other segmented choices have no box around them: only the picked one is filled, and the
rest are quiet text. Controls in a title bar are ghosts that tint under the pointer, as Aside's are;
the one main action keeps its fill.

A page groups what it holds as both apps do: each group's name, what it is for and its action sit
above it, never inside a card (`Section` in `components/page.tsx`). Settings go in a card that
holds only rows split by hairlines (`Item variant="row"`), a form in a plain card, and anything else
stands open.

An empty page has no box around it: its icon, words and the one way to start stand in the open, and
the title bar doesn't repeat that way. A dashed edge marks a place to drop files or a video to use
as a reference. It turns solid under the pointer.

## Canvas

The storyboard canvas is a freeform board. A storyboard row holds its cuts in one line, left to
right; notes, references and loose cuts sit anywhere. Rows sit side by side to compare
alternatives, and a row's videos stay attached to it.

### Finding the controls

- One bar above the canvas stays on one line even with chat open. The breadcrumb leads back to
  earlier stages. Its version menu (v7 ▾) groups version jumps, 버전 비교… and the before/after
  view. The primary split button makes the video; its arrow offers 요청 덧붙여 만들기… to add
  instructions to the plan and edits in the production dialog. In 크게 보기 the bar keeps only the
  breadcrumb, save errors and 수정본 도착. The player's × closes the large view.
- The app icon rail hides on the canvas. ⌘B toggles the sidebar. ⌘K shows the 캔버스 group first
  in the command palette. 새 창에서 열기 moves the canvas into its own window, and the main window
  shows the video editor beside it: player, timeline, strips and the editor chat, which talks about
  the video. The canvas window has its own prompt and ⌘K palette. 캔버스 창 보기 in the main title
  bar brings the window forward, and controls that open the canvas from the editor do the same.
  다시 붙이기 (in either window) closes it and shows the canvas in the main window again; closing
  the window itself keeps the editor, and 기획 캔버스 reopens the canvas there. The window opens
  where it was last closed. It keeps the page it showed while the editor sends requests and while
  a video is made from it; a video made from unsaved edits follows the version those edits were
  saved as. Moving the canvas into its own window or back, or renaming a row, doesn't cancel a
  jump to a result. If the canvas was in its own window when you started or when the result
  arrives, picking a page, version or cut in the meantime keeps your choice, even if you picked
  the same version again. Closing the window yourself keeps it closed. A result opens only once
  the video has loaded with that result in it. Switching tabs doesn't change where a request
  came from: answering from a planning page keeps that page, even during a reload. Sending
  `/storyboard` from the video opens the new storyboard on return unless you picked another
  page or the canvas has its own window. A page the canvas
  window held on its own, rather than one the user picked, stays that way after the app restarts and
  still follows one request about notes after another. While it is open, the editor hides 기획 캔버스 and
  the 기획 기록 menu's 편집기 item. In the canvas window, Undo and Redo act on typing in text
  fields or on canvas changes such as drawing a figure. They never touch the video. The figure
  tools and their keys work as on the docked canvas.
  Both windows edit the same video and share the same chat. You can edit a note in one window
  while you split a clip in the other. If someone else or the agent changed the same part, the
  board shows the latest version and asks you to check it before trying again. If even one of
  the cuts or notes in a request disappears, the board keeps the prompt and asks you to select
  again rather than sending only part of the request. The editor's
  Undo and Redo (by button, key, menu or palette) still act on the video. What agents make still
  shows in both windows. Version history, a preview or a merge in the editor leaves the canvas
  window as it is; a docked canvas closes for those as before.
- The bottom pill holds 선택 (V), 이동 (H), 메모 (N), 자료, 새 줄 and ⌘K. Hold Space to pan
  temporarily. The zoom percentage opens the zoom menu: ⇧1 fits everything, ⇧2 fits the selection,
  ⇧0 returns to 100%, and + and − zoom in and out. Canvas shortcuts leave text fields and input
  composition alone. The hint above the pill stays until the first selection and shows again
  when there are no rows.
- Hover, keyboard focus or selection reveals card tools, row details and note headers. Double-click
  a cut card for 크게 보기, or press Enter on a focused card for 직접 편집. Double-click the
  viewed row's title to rename the plan. Enter or leaving the field saves it; Esc cancels.
- The selection bar sits above the selection and the prompt starts as one line below it. Neither
  covers the selected content. If the bar would cover other content or won't fit above, it sits
  just above the prompt instead. Pan the canvas up just enough to fit the prompt rather than
  flipping it over the content.

### Working on the canvas

- Rows, free items and cuts move by their grip, which uses the grab cursor while it waits and the
  grabbing cursor while it moves. Rows and free items stay movable while a request runs, and notes
  and references can still be added or removed; only cuts, which change the plan, wait for it. A
  grip that can't move (any grip with the hand tool, a comparison, an open cut editor or a preview;
  a cut's grip while a request runs) dims and keeps the arrow cursor. Dropping a cut outside its
  row leaves it on the canvas; dropping a loose cut on the active row puts it back in the plan, or
  just moves it while a request runs. A row's header buttons stay clickable while the canvas is
  locked by an open cut editor, a comparison or a preview, but not with the hand tool, where a press
  on them pans.
- A selection is what the next request is about. A marquee from empty canvas takes notes,
  references and loose cuts whose center it covers and rows it fully covers. Over the active row it
  takes the cuts it touches, or the row itself once it covers the whole row. Shift adds to the
  selection, clicking a free item's frame selects it (Shift toggles), and Esc clears. Selected
  items and rows wear the same brand ring as selected cuts. Region selection inside a drawing and
  selections of cuts alone behave as before. Inactive rows ignore drags that start on them and
  open with a click, so looking at another row never starts a selection.
- With canvas items selected, the selection bar and the chat composer show a count chip
  ("메모 3개 · 참고 자료 1개 · 컷 2개 · 줄 1개"). Sending waits for pending canvas edits, then asks
  the agent about exactly those items; selected cuts of the active row go along as a cut revision.
  Chat on the canvas page with nothing selected lets the agent change any item. A chat or canvas
  request keeps the canvas on screen, still showing the version you were looking at, while it
  runs and only switches the page when the agent returns a new plan version; a request that only
  changed the canvas shows the agent's reply in the chat.
- An agent's canvas change lands at once, without a comparison. The items it added or changed get
  an outline in the selection color that stays until the next pointer, wheel or key on the canvas
  itself (after a short grace), then fades; typing in chat or switching the shown version keeps it.
  A pill at the bottom of the canvas says how many places changed, how many it skipped because the
  user changed them in the meantime, and how many notes it didn't add again because they were
  already there, and offers 되돌리기 (Undo) and dismiss. It clears for good once a request sent
  after the change, the user's own canvas edit, a storyboard draft edit, a switched working version
  or a version from another request makes it stale; the agent's own follow-up rows and versions
  for the same request, and a request queued before the change, don't. Undo puts the canvas back
  as it was before the change and briefly says so. The request in chat keeps the same summary with
  its own Undo. A change that applied nothing, such as a note that was already there, shows no pill
  and no Undo. Under reduced motion the outlines appear and disappear without fading.
- Canvas items that appear after the canvas has opened, such as agent alternatives or a new film
  row, bring themselves into view when their center is outside the visible view, never zooming in
  past the current zoom. The pan waits while the user drags, marquee-selects or types in a canvas
  field and lands when that drag or typing ends, and leaves a new item the user added in view alone;
  a duplicated row keeps its own framing of both rows. Under reduced motion the view jumps instead
  of panning.
- Opening the planning canvas frames the working row at a readable zoom, at least 66% so cut
  descriptions show and never past 110%, with the row's left edge and header in view; a row that
  is wider than the pane keeps its left edge in view and runs off the right instead of centering.
  With no working row the canvas fits everything. Leaving and reopening the canvas for an item
  restores the view the user last left it at in that workspace, also after a reload; the 기획 캔버스
  entry keeps that view, while a newly made film row still opens framed on its row.
- Choosing a version in 기획 기록 that opens a temporary row frames it once at the same readable
  zoom. Editing, live updates and restoring the session do not repeat the jump.
- 정리해 줘 keeps to what is selected: with several items or a row selected it arranges positions,
  sizes and grouping without rewriting text, removing items or adding notes; with one note or loose
  cut selected it rewrites that item's text in place. Words in the request that say otherwise win.
  An added note whose text is already on the canvas is skipped, so asking again converges.
- 시안으로 영상 만들기 and the production dialog's make button show a spinner and 만드는 중… and stay
  disabled while the production request is being placed. An open production whose run finished
  without a film or a question offers "Claude로 다시 시도" on its request card. One whose run already
  saved the film says "영상은 저장됐지만 요청이 아직 열려 있어요" and offers "Claude로 마무리", which
  reruns it to check the saved film (and its style frames) and resolve, and 이대로 완료, which
  resolves it as is. Neither offer shows while another run, a waiting request or a send is in
  progress on the item.
- Notes are text fields: their text selects and edits normally, also while a request runs. 메모
  adds a note and puts the caret in it, also when the canvas has its own window.
- Zoomed out, note text, note labels and row titles keep a readable screen size instead of
  shrinking with the canvas. Below 80% zoom, or when the row is too narrow for all its actions,
  the row's controls (캔버스에 놓기, 줄 복제, 줄 빼기) move into a toolbar above the row that keeps
  its screen size and shows while the row is pointed at, selected or holds keyboard focus, and
  while the pointer is on the toolbar. Pressing its padding or a disabled button neither starts
  a marquee nor clears the selection.
- Every row action shows its labels: 줄 복제 and 줄 빼기 keep their icons beside the words and
  캔버스에 놓기 has words alone. The primary action comes first in the action group (바뀐 컷 N개
  영상에 적용, else 작업 줄로 쓰기), then 가져오기, then the row controls (캔버스에 놓기, then
  줄 복제 and 줄 빼기). The title, working dot, viewing label and actions that need attention
  stay visible. Hover, focus or selection reveals the grip, origin, 임시 줄, version, artwork
  progress and production chips. Only other rows show duration and cut count here; the viewed
  row's totals belong in the top bar. When the primary action doesn't fit it shortens to 영상에 적용 (N)
  (Apply (N)) with the full words as its tooltip, and other crowded actions join the toolbar so
  no button is ever clipped.
- New notes and references land in free space inside the visible view, clear of rows and other
  items; when the view has no free spot, they land at its center even if they overlap something. A
  duplicated row lands directly below its source, items in its way (also one overlapping the
  source's bottom edge) move clear of it in one step, and the view frames both rows together with
  the moved items that were visible, without zooming in past the current zoom or below readable
  zoom (66%); when they can't all fit at that zoom it frames the copy and the nearest moved items
  first. Retrying a duplicate whose copy already reached the canvas leaves that copy where it is.
- A cut's 크게 보기 has a close button in its top-right corner as well as Esc.
- Removing a row from the canvas keeps its versions in planning history. A version that is not on
  any row, such as one opened from history or a pending edit, waits in a temporary row above the
  canvas until it is placed.
- 새 줄 in the bottom pill (영상에서 새 줄 in the storyboard strip's header) makes a throwaway row
  from the current video: one cut per scene, each showing a still of that scene (the style check's
  representative frame, else the scene's middle) with the production plan's text, marked "(1/2)"
  for split parts and named by its caption or "N번 장면" for a scene the plan didn't have. It lands
  below the production's row, opens as the active row and the canvas frames it; from the editor
  with the canvas in its own window, that window comes forward. With that window, if it was
  closed or moved to another page meanwhile, the row is made but the canvas stays where it is.
  If the canvas stays docked, it opens the new row even after another pick. The video doesn't
  change until cuts are applied. Without a saved video or a production behind it, while a video
  edit is still being saved, or while previewing an older version from history, the button is
  disabled in both windows and its title says why. Opening history without choosing an older
  version is fine. Starting a preview or clip edit while the row is being prepared stops it
  before it saves. If the video changed in the meantime it says "영상이 바뀌었어요.
  줄을 다시 만들어 주세요." and the next click uses the new video.
- Asking for several options for selected cuts ("두 가지 안") gives one version per option, each on
  its own row stacked directly below the source row, headed by the agent's short title for the
  take or "<source title> · n" when it gives none; the source row keeps its version and items in
  the way move down.
- With cuts selected on a row whose cuts are scenes of the current video, the selection bar's ⋯
  menu offers 영상에 적용. A canvas row whose plan (unsaved edits included) has cuts that
  differ from what the live video was made from and play in it, ignoring
  stills, shows 바뀐 컷 N개 영상에 적용 (Apply N changed cut(s) to video) in its header, and so does the
  temporary row for a version not yet on the canvas; the production's own base row and rows made
  from the video don't, and the button is disabled while a production starts, the canvas is busy or
  locked, or a comparison is open. Even if the dialog is already open, you can't confirm Apply
  while a clip edit is saving or you're previewing an older video or a merge. If either starts
  while Apply prepares the row, it won't submit the request. While an apply request for the row's
  version is queued or running, the header shows a spinner badge naming its cuts ("2, 6번 컷 적용 중" / "Applying cuts
  2, 6") in place of the apply button. Applying from a row views that row first, then checks the
  changed
  cuts with that row's plan, and confirming applies that row's plan. Both open the same dialog. It
  lists the cuts to apply (number and short headline) with checkboxes, all checked; unchecking a
  cut re-checks the preview for the picked subset after a short pause, keeping the old preview
  visible with a small loading state until a reply for the current pick arrives. It then says, in
  plain words, which scenes the cuts replace ("1–2번 컷 → 영상 1–2번 장면 (0:00–0:04)"), how much
  later scenes move or which start at another time, that music and sound stay where they are,
  which scenes changed in the video since the row was made, and which cuts can't be placed; those
  disable 적용 until the user picks again, and so do no picked cuts or a pending check. It also
  says the AI will remake the
  changed cuts in the video and how long that usually takes on this item: the median of its finished
  production runs in whole minutes, at least 1, preferring runs that applied cuts ("AI가 바뀐 컷을 영상에 다시
  만들어요. 지난번엔 약 3분 걸렸어요."); with no finished run it only says it can take a few minutes. The check
  reads the row as it is now, unsaved edits included, and a check that returns after the selection
  changed is dropped. 적용 sends a production request for only the picked cuts, which keeps the
  one-step Restore of any production; while it is sent the dialog stays open, and if the video
  changed since the check it closes, says so and keeps the selection so 영상에 적용 checks again.
  Its request card shows progress, the compare and Restore like any production, and Restore undoes
  it in one step. When an adopt request sent or running during
  the session finishes and the live film is the one that production made and has its cuts as scenes,
  the editor selects the first unbroken run of those scenes in film order and plays it on a loop;
  the other changed cuts stay marked on the timeline. Each request lands once, and one whose video a
  later production already replaced doesn't, and one undone or replaced while armed is dropped and
  never lands later. An armed request still waits while its film hasn't caught up or its first
  version hasn't been saved yet. Requests
  already finished when the item opens leave the
  editor alone, and a preview of an older version, a caption edit or the open board hold the landing
  until they close. While an apply request on the viewed row is waiting for the board's agent or
  running, read from the request record, the selection bar shows "2, 6번 컷 적용 중" and
  refuses another apply; the row header shows it too, and a reloaded or
  second window shows and lands it when it finishes. The dialog before sending stays in memory.
- The working row is the storyboard version the current plan stands on: the current version when it
  is a storyboard, else its nearest storyboard ancestor, or none if there isn't one. A neutral
  dot marks 작업 줄 (Working row), and the breadcrumb's neutral check follows it. An AI reply
  with ideas doesn't move the dot. Viewing another row shows "v5 보는 중" (Viewing v5) and
  작업 줄로 쓰기 (Make working row) in its header. That button saves any draft as a new version
  first. On ideas and outline pages the action is in the version menu. Row borders stay neutral
  unless selected. When the working row has line, visual or purpose edits (saved or not) that the
  viewed row lacks, the viewed row's header says "v9의 수정 1개가 이 줄엔 없어요" ("1 edit from v9 isn't in
  this row"), counting edited fields rather than cuts, with 가져오기 (Bring over), which copies only
  those missing text edits into the viewed row and keeps its seconds, stills, sketches and frames. A
  row that already has those edits, or that changed the same field itself, reports nothing missing.
  The neutral notice and its action sit beside the title and scale with it when zoomed out.
- While a board-page request can be sent, the composer keeps a quiet line naming the row it builds
  on: the viewed row's version and plan title ("v11 · 영상에서 가져온 콘티 기준" / "Based on v11 · …"),
  truncated when long. Requests build on the viewed row, so the line says which row that is.
- A row's header badges where it came from, with its source version when it has one: 영상에서 · v7에서
  (From video · from v7), 사본 · v7에서 (Copy · from v7), 내 수정 · v7에서 (My edit · from v7), or AI 대안 ·
  v7에서 (AI option · from v7). A duplicated row whose title still matches its parent's reads "<title>
  · 사본" ("· copy"), and an AI option whose title matches its parent's reads "<title> · 안 A" ("·
  Option A") by its option index; film rows keep their stored title. Inactive rows show each cut
  card's number (01) and duration in its header, and use the row's title in the card and its open
  label.
- A cut card's headline is its purpose (what the beat reveals), falling back to the visual when the
  purpose is blank. A cut's line shows below the headline in muted text when it isn't empty, in the
  canvas card, the storyboard compare and preview cards, and the first-cut plan; on a canvas card it
  follows the card's compact state, hiding with the visual when zoomed out, so filling in a line
  never changes the headline. Cards clip their text to the fixed card height and shorten the visual
  when a line is shown.
- Comparing versions pairs the viewed version with the version it was built on (its parent) and,
  when the left side is that parent, labels it v9의 바탕 (what v9 came from), so a parent several
  numbers back isn't misread as skipping the versions between.
- Edits save automatically. The bar shows a spinner and 저장 중… (Saving…), then 저장됨 (Saved)
  for about two seconds. Otherwise it stays quiet. While edits remain, it counts changed cuts
  as "수정 2개" ("2 edits") or says 수정됨 (Modified) for other fields. 새 버전으로 저장 (Save
  as new version) keeps a version to compare or return to and updates the breadcrumb. 수정 취소
  (Discard edits) asks first. A save conflict stays visible as 이 기기에만 저장됨
  (Saved on this device only) and offers retry, keep my edit as a new version and reload.
- The version menu's before/after toggle compares the shown plan with the state before its most
  recent change, marking the cuts that differ: an unsaved edit with the version it started from, a
  manual version (edit, copy or duplicate) with its parent, and an agent revision with the request
  it answered. When the plans match, or there is nothing to compare, the toggle is hidden; a
  comparison whose before plan disappears leaves the compare view. The toggle names the change it
  steps back from, 내 수정 전 보기 (Before my edit) or AI 수정 전 보기 (Before AI edit). While
  comparing, the 지금 보기 (Back to now) chip in the bar returns to the current plan.

## Storyboard strip

The editor's video plays as before. Above the timeline, a thin strip shows the cuts of the
production that made the film, each as wide as its span in the film, with a small drawing and its
number. It follows the timeline's zoom, and the cut under the playhead gets a brand ring. A small
toggle at its right hides it; the choice is stored under `cutfac.storyStrip` and it starts shown.

- 기획 캔버스 (Planning canvas), in the strip's header next to 영상에서 새 줄 and in the editor's title bar
  next to 기획 기록, opens the planning canvas directly on the working row's version (the current
  version, or the storyboard it stands on when the agent last answered with ideas), framing its row
  when the canvas has one; without one it opens the current version, then the newest storyboard
  version, then the newest version. It hides when the item has no planning versions, while the
  canvas is already open, or while the planning page is blocked (caption editing, version history
  open, previewing an older version or merging).
- Clicking a cut selects its span. A request sent while that span is unchanged names the cut, so
  the agent gets the cut's plan with it, and the selection chip and the sent request read
  "5번 컷 · 0:11.0–0:14.0". Changing the range drops the cut. When the selected cut has a style
  frame, the strip's header shows a small labeled button next to the cut chips, "5번 컷 시안 비교"
  ("Compare cut 5"), which opens the comparison without changing the selection. A cut's hover
  title shows its purpose first, then its line (or its visual when both are empty).
- Double-clicking a cut with a style frame, or pressing B while the playhead is in one, opens the
  cut beside the video: its style frame on the left and the same stage on the right, without
  remounting the player. Esc or the close button closes it. The slider moves the player across the
  planned frames that still play in the film, and the button saves that frame as the
  representative frame for the style check. It opens at the checked frame, else the saved one,
  else the middle of what still plays, never the cut's last frame. Away from the saved frame the
  label reads "미리보기" and the status hides; at the saved frame one short line says whether the
  check matches or how layers differ, in sizes the user can see and without layer ids: one layer
  reads "레이어 하나 크기가 달라요 (시안 220px → 영상 88px)" ("1 layer resized (style 220px → video
  88px)") and several share a counted reason ("레이어 2개 …" / "2 layers …"), listing two reasons
  and counting the rest ("외 N곳" / "+N more"). Each flagged layer is outlined on both pictures, its
  planned box on the style frame and its actual box on the video when there is one, in the selection
  color. Opening the comparison and moving the slider pause the player, and the outlines and the
  status show only while the video is within half a frame of the checked frame.
- When video edits break the one cut, one span mapping, the cut stays in the strip as a muted
  segment labelled "N · 영상에서 바뀜" wherever it plays. When it plays in several pieces, each
  piece shows its piece number ("N · 조각 1/2", "N · 조각 2/2") so the pieces fit the strip and stay
  distinct, while its accessible name and hover title keep the meaning ("N · 영상에서 바뀜 · 조각
  1/2"). Cuts no longer in the film show as "N · 영상에 없음" chips in the strip's header.
- In the production plan dialog a cut that plays as one part keeps 영상에서 선택, which selects the
  cut so the next request names it. A cut in several parts reads "영상에서 바뀜 · 어느 부분인지 골라
  주세요" with one button per part ("1/2 · 0:03.0–0:04.5"), and a cut no longer in the video reads
  "영상에 없음". After splits, speed changes and reorders, 캔버스에서 보기 and the dialog's open
  button still open the plan version the video was made from.
- The production plan dialog reports a saved style check ("제작 확인: 시안과 같음" or "n곳 다름").
  Without one it only counts the style frame layers the current video uses, never claiming a match
  nobody checked.
