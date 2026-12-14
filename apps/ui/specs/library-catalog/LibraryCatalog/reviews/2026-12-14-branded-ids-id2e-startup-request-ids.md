Branded ids ID2 (R6), a new chat's startup request id. A chat created with a first message to run now records its
startup request under the `ChatStartupRequestId` kind, minted `csr_` and 21 letters or digits by
`generateChatStartupRequestId`, where it was minted under the HTTP request prefix `req_`. The library's
`consumeChatStartupRequest` port and the cancelled-draft restore's `clearStartupRequestId` take the kind instead of a
string.

Only the id's prefix and type changed. A create still journals, writes its chat record and admits its first message in
the same steps, and a consume still clears the one request whose id it names. No catalog action, guard or invariant
reads a startup request's id, so the model is unchanged, and TLC was not run for this note.

```sha256
6b0ffb90c5cabb9a6fba5d15e522b28075a6c4ff7e3bc9137ed9359ddf7f217a  apps/libs/project-library/src/runtime/project-library-commands.ts
7a6a5a4845fe8e9c85a3f03594f6b692dd0a99e649d648ba806eff2cb0c3052d  apps/libs/project-library/src/runtime/project-library.ts
```
