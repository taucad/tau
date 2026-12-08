---
workbench-panes: minor
viewer: minor
agent-plugin: minor
---

Moving the pointer over the viewer and dragging the divider beside it no longer stall a tablet.

The hover label beside the cursor no longer writes custom properties to the viewer stage at every pointer move. Safari restyles every element under a changed inherited property, so each move restyled the whole viewer. The label now moves itself with a `translate` of its own, and nothing is written until a part is under the pointer. A drag (any pressed button or touch) hides the label instead of moving it, so a touch stroke or an orbit no longer re-renders the stage.

A divider drag holds the canvas's drawing size and stretches its last frame with CSS. The first step of a resize applies at once. The latest size applies once the layout has been still for 150 ms, so the drag no longer reallocates the renderer's buffers and draws two frames at every step. Dock and pane dividers now write their separator attributes only when a value changes, rather than all of them every frame of a drag.

`@taucad/workbench-panes` replaces `placeModelComponentNameBadge` with `createModelComponentNameBadgePlacement` and `modelComponentNameBadgeTranslate`. `HoveredModelComponentBadge` takes the `placement` its stage moves.
