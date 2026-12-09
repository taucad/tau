---
cli: patch
---

`tau serve --machines` and `tau mcp --machines` no longer also need `TAU_MACHINES_ENABLED`. The `--machines` flag (or `TAU_HOST_MACHINES=true` for `serve`) is the opt-in, and the environment variable is gone.
