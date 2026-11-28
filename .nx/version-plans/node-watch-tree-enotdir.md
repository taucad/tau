---
filesystem: patch
agent-host: patch
---

`watchTree` takes `{ persistent }`, which keeps the process alive as `fs.watch` does by default; the agent-host Node chat store's watch uses it, as its `fs.watch` did. `watchTree` also follows a root that is a symbolic link to a directory, and opens no further watch once a change callback has closed it.
