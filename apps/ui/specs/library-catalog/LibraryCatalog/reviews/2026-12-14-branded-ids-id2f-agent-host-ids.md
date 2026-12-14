Branded ids ID2 (R6), the agent placement host id. The library's `adoptLegacyChatPlacement` port (its `accept` callback
and the placement it answers) takes an `AgentHostId` from `@taucad/project-core/agent-host-id` where they took the plain
`TauAgentHostId` string union. The id's text is unchanged: `origin`, `desktop` and a paired computer's id are read as
before, bounded at 256 characters.

Only the type of the placement host id changed. A create, a consume and a legacy placement's adoption still journal and write the chat
record in the same steps. No catalog action, guard or invariant reads a placement host id, so the model is unchanged,
and TLC was not run for this note.

```sha256
8a6d3c0f589290afda46e59540d25158dba6f35bd357996cf1357d83ccd400df  apps/libs/project-library/src/runtime/project-library.ts
```
