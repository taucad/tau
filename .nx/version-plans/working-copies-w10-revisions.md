---
revisions: patch
---

Two fixes to a held copy's reports (project identity working copies W10).

- A held copy's open whose record devices cannot be read (an unparseable `.git/ops-devices.json`) now tells the host through `onCloudHeld` that the copy is held, before the read's failure goes to the open's diagnostic. Before, `onOpened` never ran, and a host with no device-side hold reported the copy as not held.
- `reconnectCheckouts()` counts the linked checkouts whose ids the listing after **Reconnect** has and the listing before did not. Before, it counted the listing's growth, so a checkout that went missing meanwhile cancelled one that came back.
