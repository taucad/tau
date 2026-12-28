---
mcp: minor
---

`@taucad/mcp` exports `ViewerModelId` with `viewerModelIdSchema` (one model the viewer’s server prepared for its page) and `ViewerCaptureId` with `viewerCaptureIdSchema` (one capture the server asked a page for), both any characters, 1 to 64 of them, and the viewer’s types name them. `TauViewerWorkbenchState.viewId` is a `WorkbenchViewId`. `TauMcpDispatchOptions.toolCallId` and `TauMcpCall.toolCallId` are the `ToolCallId` of `@taucad/project-core/chat-history-id`: the adapter mints one for each call, so a dispatcher no longer checks it, and a caller of `call` parses its own with `toolCallIdSchema`. The tools’ input schemas are unchanged, except that a page’s read and share calls bound the model id to the 64 characters every other call already did.
