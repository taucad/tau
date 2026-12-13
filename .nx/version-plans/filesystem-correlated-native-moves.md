---
filesystem: patch
---

A native `moved` fact that names its previous path is now published as the exact events of its two ends: the previous path deleted and the new one written or created, on every mount that shows either. Before, every move made the whole root report `directoryChanged` at each mount and at `/`, so every watch on the root had to re-read everything. That happened after every atomic write echoed back by Chromium's `FileSystemObserver`, a camera-pose save among them. A move from a path nothing ingests (a checked write's staging under the root's `.tau`), from workspace app state or from a Chromium swap file counts as a write of the destination only. A move without a previous path still resummarizes the root.
