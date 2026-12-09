An automated review of #3540 led to three changes to the host's tail. The model holds as before; no spec or configuration changes.

`live-tail.ts` now charges a block's retained metadata against the caps: an entry's bytes are its content plus its latest phase or reasoning summary plus its start's when that is another string (`blockUnits`). Before, a long reasoning summary on a short block was kept uncharged. The model's `TailSize` counts content units only and abstracts metadata away; charging more only makes `DropAtCap` fire sooner, and a drop is the same transition whatever its size (`dropped` for the rest of the run, which `overflow` and every target already explore). The subscriber budget is unchanged: `snapshot`'s early exit still compares a lower bound, since every charged unit goes on the wire at least once (the content in the delta, the latest metadata on the delta or the end, the start's on the start).

The process cap is now held across every launcher of one JavaScript realm (`LiveTailPool`, `processLiveTailPool`): a browser worker makes a launcher per project, and each counted its own 32 MiB before. Entries stay keyed per launcher and chat, so one launcher's subscribers are never sent another's events. A chat's message can now be dropped because another launcher's chats grew. That is a `DropAtCap` drop triggered by state outside the model; no property depends on why a message was dropped, only that it stays dropped for the run (`TailBounded` holds a fortiori, and the safety and liveness properties are checked with drops in `overflow` and the targets).

`createFanOut` is unchanged. In `agent-launcher.ts` a writer's `LOG_FENCED` now empties the tail only while that writer's generation is the chat's current one: a closed writer's `durable()` answered `LOG_FENCED` after the chat's next writer opened left the next generation keeping nothing (the model has one writer per generation, and a fence there is that writer's, which is what the code now does).

```sha256
864b6fe646a355eb3dfdbe39401fd724237b69e190f718f5c1898e6e64c25f97  packages/agent-host/src/launchers/live-tail.ts
```
