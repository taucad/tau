---
title: 'Preview Surface Policy'
description: 'Layout and interaction rules for full-size preview viewers (parts, images, files): a large inset sheet, one header row of identity and controls, set navigation, and a side panel of item details and chat.'
status: active
created: '2026-12-17'
updated: '2026-12-17'
related:
  - docs/policy/ux-policy.md
  - docs/policy/ui-policy.md
  - docs/policy/design-policy.md
  - docs/policy/accessibility-policy.md
  - docs/policy/mobile-ui-policy.md
---

# Preview Surface Policy

Internal reference for any surface that opens one item of a set at full size to look at it: the part gallery (`@taucad/workbench-panes/model/part-gallery`), and the image and file viewers that follow it.

## Rationale

A preview is the one place where a modal earns its keep ([UX Policy](ux-policy.md) Rule 1 is about edits, not looking): the person wants the item as large as the window allows, then wants to get back to where they were. The layout these rules encode is the one mature file viewers converge on: a large sheet with a margin that closes it, one header row that says what you are looking at and holds every control, previous and next through the set, the item's details beside it, and the conversation a click away so a question about it needs no context switch. Writing it down keeps every Tau viewer the same, so a person learns it once.

## Rules

### 1. A Large Inset Sheet, Closed by Its Margin

Open the viewer as a `Dialog` whose content fills the window less a fixed margin on every side: `inset-3` on a phone-sized window, `sm:inset-6`, and `lg:inset-x-10 lg:inset-y-8`. Never give the sheet a fixed or maximum width (`max-w-5xl`), and never centre a small card.

The margin is the dialog's overlay, dimmed (`bg-black/60`). A click anywhere in it closes the viewer, as Escape does; never add `onPointerDownOutside` prevention to a viewer.

**Why**: the item gets the whole window, and the way out is the biggest target on screen.

CORRECT:

```tsx
<DialogContent
  scroll='contained'
  overlayClassName='bg-black/60'
  className='@container/sheet inset-3 flex w-auto max-w-none translate-x-0 translate-y-0 rounded-xl p-0 sm:inset-6 sm:max-w-none lg:inset-x-10 lg:inset-y-8'
>
```

INCORRECT:

```tsx
<DialogContent className='top-12 bottom-6 sm:max-w-5xl'>
```

### 2. One Header Row: Identity at the Start, Controls at the End

The sheet opens with one 48 px row (`h-12 border-b px-3`). Nothing else sits above the item.

| Slot (start → end) | Content                                                                         | Notes                                                   |
| ------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Format             | `FormatBadge` of the item's format (a part's source extension, an image's type) | Tooltip names the source file                           |
| Name and picker    | The item's name with a chevron; the menu lists every item in the set (Rule 3)   | Plain text when the set has one item                    |
| Context            | Muted metadata: a part's place in the model, a file's age or version            | Hidden in a narrow sheet; each crumb is a link          |
| Position           | "2 of 10", `tabular-nums`, `text-xs text-muted-foreground`                      | `role='status'`; screen readers hear the name too       |
| Previous, Next     | `ChevronLeft`, `ChevronRight` ghost `icon-dense` buttons                        | Only when the set has more than one item                |
| Download           | The item itself, named after it                                                 | Only once there is something to download                |
| More (⋯)           | Every other verb (Rule 5)                                                       |                                                         |
| Side panel         | `PanelRightClose` / `PanelRightOpen` toggle, `aria-pressed`                     | Rule 6                                                  |
| Close              | The ghost `X` (`CloseIcon`), "Close preview"                                    | Moves to the side panel's row while it is open (Rule 7) |

Every icon button carries a tooltip with its name and, when it has one, its key (`KeyShortcut`), as the "Next →" tooltip does.

### 3. The Set Is Browsable Three Ways

A viewer opened on one item of a set shows the whole set: the arrow buttons, the `←` and `→` keys (wrapping at both ends, ignored while typing), and the name's picker menu, which lists every item with a small thumbnail and checks the shown one. The picker replaces a filmstrip along the stage's foot: the stage stays clear for the item.

**Why**: arrows serve stepping, the picker serves jumping, and neither costs stage height.

### 4. The Stage Is the Item

Below the header the item fills the remaining space, centred, `object-contain`, on the stage surface. Status that cannot wait (rendering, failed with Retry, hidden in the viewer with Show) sits in one small chip in the stage's top-start corner. Never put controls, captions or a toolbar over the item.

### 5. Verbs Live in More; the Header Holds Only What Every Visit Needs

Download, position and navigation are always in the header. Every other verb (reveal in tree, focus, isolate, add to chat) goes in the ⋯ menu, with the chat verb last after a separator. A verb that acts on the workspace behind the sheet closes the sheet after it acts; a verb whose result shows inside the sheet keeps it open.

### 6. A Side Panel on the End Edge, Toggled and Remembered

The sheet has one side panel on its inline-end edge, `clamp(20rem, 32%, 28rem)` wide, with its own 48 px header row level with the main one. The header's panel button and the `I` key toggle it. Its header names the panel; when there is more than one panel its name is a picker. The viewer remembers whether the panel was open, and which panel the person chose, for the next open in the session.

In a sheet narrower than 48 rem the panel stacks under the stage at half the height. The container query reads a wrapper inside the sheet, never the sheet's own classes: a container cannot query itself.

### 7. The Item's Details Lead; Chat Is One Click Away

The side panel opens on the item's own details (a part's Properties): a preview is for looking at the item, and its facts are what the person reaches for first. When the host has a chat it is the next panel, chosen from the panel picker or opened by "Add to chat". The host passes it as a panel (`sidePanels`, id `chat`), and renders the viewer where the chat's session and composer scope reach it (the Tau desktop workspace's `PartGalleryOutlet`). A panel the person chose is remembered for the next open (Rule 6).

"Add to chat" opens the chat panel and inserts the item into its composer without closing the viewer. The composer that mounted last takes inserted references; when it unmounts, the one before it takes them again (`ChatContextInsertionProvider`), so a chat in the viewer never takes references away from the workspace's chat lane.

A chat inside the viewer leaves out the lane's own header row (`ChatHistory hasTitleBar={false}`): the panel's header already names it, and the lane's header binds keys the lane already holds.

### 8. One Close Control, in the Top Inline-End Corner

The viewer replaces the dialog's built-in close with its own, in the top inline-end corner of the whole sheet: at the end of the side panel's row while the panel is open, at the end of the main row while it is closed. It is the same ghost `icon-dense` `X` that [UI Policy](ui-policy.md) requires, with the tooltip "Close preview" and the `Esc` key.

### 9. Focus and Keys

On open, focus the sheet itself, not its first control, so no tooltip opens unasked. On close, return focus to the control that opened the viewer. Keys:

| Key     | Action                               |
| ------- | ------------------------------------ |
| `←` `→` | Previous and next item, wrapping     |
| `I`     | Toggle the side panel                |
| `Esc`   | Close the open menu, else the viewer |

Every key binding ignores typing in an input, so the chat composer in the side panel keeps its keys.

## Anti-Patterns

- A filmstrip or toolbar drawn over the stage
- A verb row in the side panel that duplicates the ⋯ menu
- A second close `X` beside the dialog's own
- A fixed-width centred card for a preview
- A viewer chat that mounts outside the chat session scope, so "Add to chat" silently does nothing

## Summary Checklist

- [ ] Sheet is inset on every side, no max width, closes from the margin and Escape
- [ ] One header row: format badge, name picker, context, position, previous, next, download, ⋯, panel toggle, close
- [ ] Arrows, picker and `←` `→` all browse the set
- [ ] Side panel on the end edge, toggled by button and `I`, remembered across opens
- [ ] Side panel opens on the item's details; chat follows where the host has one, and "Add to chat" opens it and keeps the viewer open
- [ ] Stacks under the stage in a narrow sheet

## References

- Implementation: `packages/workbench-panes/src/model/part-gallery.tsx`, `apps/ui/app/components/geometry/cad/part-gallery.tsx`
- Related: [UX Policy](ux-policy.md), [UI Policy](ui-policy.md) (close control), [Mobile UI Policy](mobile-ui-policy.md), [Accessibility Policy](accessibility-policy.md)
