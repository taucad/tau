---
workbench-panes: patch
---

`CaptureViewControl` shows a spinner while `onCapture` is in flight, so the first capture of a session, which waits for the headless renderer to load, no longer looks like a click that did nothing. The button is `aria-busy` and ignores further clicks until the capture settles, and its tooltip reads "Capturing view…".
