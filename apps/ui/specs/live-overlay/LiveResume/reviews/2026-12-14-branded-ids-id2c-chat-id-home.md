Branded ids ID2c, the chat id kind's home. The browser leadership imports `ChatId` from `@taucad/project-core/chat-id`
instead of the agent host's own wire module. The kind moved to the shared project core so that the page's lower layers
can name it, and `@taucad/agent-host/wire` re-exports the same schema, mint and type.

This is an import change only. The kind, its format and every value the leadership's chat table and fan-out hold are
the same. The model's actions, guards, invariants and verdicts are unchanged. The model is unchanged, and TLC was not
run for this note.

```sha256
34e7e8bed079149f3d94ead594098d6418932b64b79ffe08242edff93c83cc0e  packages/agent-host/src/browser/leadership.ts
```
