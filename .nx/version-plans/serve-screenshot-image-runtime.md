---
host: patch
cli: patch
---

`screenshot` renders under `tau serve`. It failed with "the native render addon did not load", because the image transcode ran in the built runtime child, which runs under Node's permission model without `--allow-addons`. Rendering runs no project code, so it now runs on an image-only runtime in a thread of the daemon, as the browser renders on its image worker, and the runtime child keeps its sandbox. `@taucad/host` adds `HostDaemonOptions.imageRuntime` (the worker module the daemon starts on first capture) and the tool registry's `imageClient` option; `@taucad/cli` ships that worker as `dist/bin/image-runtime-worker.mjs` and `tau serve` passes it.
