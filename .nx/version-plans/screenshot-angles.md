---
agent-host: minor
host: minor
mcp: minor
cli: minor
---

**Breaking:** `screenshot` takes `angles` in place of `mode`, with no alias. `angles` lists any of the seven canonical camera angles (`isometric`, `front`, `back`, `right`, `left`, `top`, `bottom`), each once, and a 3D view returns one image per angle, in that order, from one batch render; the default is `['isometric']`. `mode: 'single'` is `angles: ['isometric']` and `mode: 'multi_angle'` is the six orthographic angles. A call that still sends `mode` is refused, and `workbenchView` refuses any angles but the default.

- The native agent reads each stored capture's chat reference, `attachments/<sha256>.<png|webp>`, one line per image under the screenshot result, so it can hand a capture to the person with `send_files`. The reference is named from the bytes when the result returns, so the request prefix holds across the store; an existing chat that holds captures takes one `definitions` prefix break on its first request after the upgrade.
- A capture of a 3D view may carry a card picture: the same view, cuts, pose and display drawn in the delivery card's look (light, edged, transparent, no gizmo, scale bar or label, 800 × 600). `@taucad/agent-host` stores it as a chat attachment beside the capture and names it on the stored row as `cardPicture: { path }`; it is never restored into a model request and never in an MCP result.
