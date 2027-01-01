First review of the code against the model, with its first version.

One turn of the loop in `work` is `Take`, and then `Hear` or `GiveUp`: `Promise.race` gives the server's answer or, once
the time is over, `undefined`. The iterator that all workers share is the one list. `TimeIsOver` is the signal, which
also closes the connection to `tau-git`. The projects past `mostProjects` are the ones the answer names from the start.
`Give` is the end of `Promise.all`, and a `501` ends it early, which is `refused`.

The model's `no-deadline` is the first version of this code: one project that never answers held up the lists of all.

Outside the model: reading which projects the caller has, which is one question to the database before all this. An
answer that is not in the agreed form counts as a project that could not be read.

```sha256
d2fa7a8346285e4835efab91f39af55a078359799a48ddff1536bb18a20e2456  apps/api/app/api/git/artifacts.service.ts#listAll
```
