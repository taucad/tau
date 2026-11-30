---
filesystem: patch
agent-host: patch
host: patch
---

`watchTree` takes `{ persistent }`, which keeps the process alive as `fs.watch` does by default; the agent-host Node chat store's watch uses it, as its `fs.watch` did. `watchTree` also follows a root that is a symbolic link to a directory, and opens no further watch once a change callback has closed it. On macOS, a watch whose root is removed now reports the failure; the platform names that removal as a change to the root, which the watch had not checked. macOS also names a change to the root itself by the root's own name, which `watchTree` passed on as an entry inside it (so host revisions recorded a write to a path that is not there); it is now reported as the root, `''`. Host revisions now read the whole tree once when a watch's first sync cookie comes back. On macOS a watch can start delivering events only after its first writes have landed, and drops those; a save after that point could otherwise record an edited file with its old content.
