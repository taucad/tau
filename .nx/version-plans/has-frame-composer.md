---
taucad-ui: patch
---

`in-composer-collapsed:` now follows only a rich composer's `data-collapsed` attribute in a compact layout. On a phone, a served composer box (`data-composer-rest`) no longer styles its parts through a `:has()` on the box: it still matches `composer-collapsed:` itself, and sets custom properties that its parts read (`chatComposerRestBoxClassName` in `@taucad/chat-ui/components/chat-input-styles`). A `:has()` on the box that styled its parts restyled the box's subtree on every mutation inside it in Chromium.
