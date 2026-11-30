---
viewer: minor
---

C toggles the Comment tool in the viewer, as S and M toggle Section and Measure. The key exists only where a host gives the viewer its comment pins (`CommentPinsProvider` with a host), so it follows whatever gates that host. It needs a model, starting it ends Measure, and it does nothing in a text field or on 2D geometry. `ViewerShortcut` gains `'comment'`, `ViewerShortcutOutcome` gains `'commentOn'` and `'commentNeedsModel'`, `ViewerShortcutKeys.comment` gives the formatted key, and `CommentControl` takes a `shortcut` prop for its tooltip.
