---
host: minor
---

`tau serve` serves its folder to its own page. The daemon's agent server gains a `files` WebSocket route beside `agent` and `machines`: it carries the node filesystem protocol (version 13, one MessagePack frame per binary message, encoded with `msgpackAbsentUndefinedCodec`), is admitted only from the daemon's own origin with the `tau_host_session` cookie (a missing `Origin`, a listed origin, a hand-off session and a bearer are all refused), and shares the daemon's filesystem authority with the agent's tools. The page names the served folder's parent as its root and the folder as the one directory under it; nothing else under that parent can be read, listed, written or watched, including through a symbolic link.

`GET /.well-known/tau-host/workspace` answers `{ v: 1, root, directory, projectId }` to the same origin and cookie. The descriptor at `/.well-known/tau-host` is unchanged. The SPA shell sets a second, script-readable cookie, `tau_host_served=<host>`, with no secret in it, so the page knows at boot that this daemon served it. A daemon with no UI serves none of the three.

`@taucad/host` exports `hostWorkspacePath`, `hostMarkerCookieName`, `nodeFsPortOfSocket`, `servedFolderOf` and the `AgentServerFiles`, `HostWorkspace`, `ServedFolder` and `ServedFolderRefusal` types; `startAgentServer` takes `files`, and `serveStaticUi` takes `markerCookieName`.
