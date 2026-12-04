`chat-turn-host.tsx` rebuilds the snapshot's kernel object at admission from the routing set as it is then. That rebuild now passes the agent's `proseStyle` to `projectSnapshotKernel`, so the kernel text of a chat under the `human` prose style is rendered for that style again and not replaced by the standard one. Only the `guidance` string inside the admitted agent's snapshot changes, and only for such a chat; with no style the object is the same as before. The admission is built at the same step, from the same turn, with the same key, message and trigger: nothing reaches the queue, a command's identity, an acknowledgement, a barrier, the outbox move or `DropApplied`. No action, guard, invariant or verdict changes, so the model is unchanged and TLC was not run for this note.

```sha256
eb3fc75742a1d96eed0fd175f04652fe0edaa94a71fe22bece134ac8e17e4f5a  apps/ui/app/chat-clients/chat-turn-host.tsx
```
