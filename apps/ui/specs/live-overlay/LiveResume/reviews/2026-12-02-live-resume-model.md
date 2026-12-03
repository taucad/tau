The model is new (chat reconnect charter W1b), so this review records the three sources as they stand when it lands. As built, `createFanOut`'s `subscribe` registers a subscriber for events published after it and replays nothing, which is `Subscribe` with `KeepTail = FALSE`; the conflater merges only consecutive deltas of one block that state no offset, so a merged delta applies as its parts would and conflation is not an action; and `projectAgentHostLiveEvent` places a delta that states an offset within what it holds, drops one past it, and appends an offset-less delta, synthesizing a start when it holds nothing of the block, which is `Apply` with `Anchored = FALSE`. The `today-Converges` and `today-ShownIsPrefix` configurations record those two behaviours as defects for W2 and W4.

```sha256
857a345f234f2b9cd3e1700689d8ba6077764999c641017ff278342f85ac58a1  apps/libs/chat-ui/src/services/agent-host-event-projection.ts#projectAgentHostLiveEvent
657c76490515fd72c1e4182045d6e4014f5443ad38f1d3f38e73666d91d334b2  packages/agent-host/src/launchers/agent-launcher.ts#createFanOut
7d8238b6d6948ae12ab8951627380ff8b890c065a3d63eebca1f0424ca5e4887  packages/agent-host/src/launchers/live-conflater.ts
```
