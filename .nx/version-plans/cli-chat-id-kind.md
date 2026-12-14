---
cli: minor
---

`tau agent` and `tau tui` parse the chat id they are given before they reach a host (branded ids ID2): 1 to 128 letters, digits and `. _ : -`, never a whole `.` or `..`. Anything else exits with `CHAT_ID_INVALID` (usage, exit code 2) before it dials. Every chat id the Tau UI mints, and every name an earlier `tau agent run` was given from those characters, still works, so such a chat can be followed, steered and resumed with this CLI against a host of either version. A chat an earlier CLI named with any other character (a space, for one) can no longer be addressed (no fallback, operator ruling OQ-B5).
