---
cli: minor
---

`tau serve` serves its folder to the page it serves: the page reads, writes and watches the folder through the daemon's new same-origin `/files` route, and learns the folder from `GET /.well-known/tau-host/workspace`. See the `host` entry for the route.

**Breaking:** `tau serve` refuses a workspace that is a filesystem root or whose name starts with a dot, and exits 2 with `WORKSPACE_UNSERVABLE`. A served project is a folder inside a root, and Tau does not open a dot-named folder as a project. Serve a folder with another name, or a folder inside it.
