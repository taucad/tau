Branded ids ID2f, the readable ACP session part. `assistantChunks` now passes an `acp-session` data part through
`withUnreadableAcpSessionIdsDropped` (from `@taucad/chat`) before `acpSessionDataSchema` parses it, so a part whose
host or session id its kind refuses keeps every other field (plan, commands, title, modes) with that id removed,
instead of being dropped whole. The stored-message read shares the helper, so a session part reads the same from a
durable row and from the live projection.

The change touches only the `acp-session` branch of the fold. The model's blocks are text and reasoning blocks, and
ACP session data is presentation state it leaves out: it carries no offset, no block key and no unit of text, and
neither the page's filter, the anchoring nor the checkpoint fold (`FoldDurable`) reads it. The text and reasoning
chunks a checkpoint row folds into, their order and their ids are unchanged. The replay, its anchoring, the checkpoint
fold and every action, guard, invariant and verdict of the model are unchanged. The model is unchanged, and TLC was
not run for this note.

```sha256
6c05981533b78e26a46b3994e68f7fd5f92ca263c483f2834370c68a914b238b  apps/libs/chat-ui/src/services/agent-host-event-projection.ts#assistantChunks
```
