---
agent-plugin: minor
host: minor
viewer: minor
workbench: minor
---

The viewer settings menu no longer offers Frame rate or Timeout: an app sets each once, in its own settings. Kernel settings now closes the Viewport section, and the Rendering section is gone.

Breaking:

- `ViewerSettings` and `ViewerControls` no longer take `operationTimeout` or `frameRate`, and the `ViewerOperationTimeout` and `ViewerFrameRate` types are removed. Pass the frame rate through the viewer environment's `frameRateLimit`, and set the timeout on the runtime client with `setOperationTimeout`.

`@taucad/viewer/graphics/three/display-refresh` is now an entry, so an app can name the display's refresh rate beside its own Frame rate setting. The workbench skill no longer teaches an entry's `renderTimeout`: the record still accepts it, `tau mcp` still applies it, and the Tau app does not.

The agent plugin's viewer page no longer offers a render timeout. `tau mcp --operation-timeout` sets the wait for every file.
