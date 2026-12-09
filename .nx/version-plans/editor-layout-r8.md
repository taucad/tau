---
taucad-ui: patch
viewer: patch
---

`DropdownMenuContent` takes `isPrerendered`: a non-modal popover menu renders nothing before its first open, then stays mounted, hidden in a `React.Activity` while closed, with a fresh copy rendered at idle priority after each close, so opening it again mounts nothing. Every open still starts at the root view with the first row as its keyboard stop, and a close still returns focus to the trigger. A phone drawer and a `modal` menu ignore it.

The viewer settings menu passes `isPrerendered`, so reopening it mounts none of its rows.

A popover menu closed by an outside press while a sub-view was open now reopens at its items; it reopened empty.
