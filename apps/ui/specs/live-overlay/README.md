# Live overlay presentation

`LiveOverlay.tla` checks the one chunk stream a watched run presents to the AI SDK when durable rows and the live preview both feed it.

`packages/agent-host/specs/SeamDelivery.tla` proves the projection applies durable rows as a prefix of the log. It does not model the live preview, which arrives on its own subscription and is appended to the same stream. The host makes a step's tool results durable before the next model request starts. The page reads the two channels independently, though, so the next step's live reasoning can be presented before those results are folded.

A durable tool result projects as its output, then `finish-step` and `start-step`. The SDK reducer forgets its active text and reasoning parts on `finish-step` without closing them, and it rejects the next delta of a forgotten part. The watch stream then errors. Tool results folded after that never reach the page, so their calls keep spinning until the step ends and the transcript is materialized again.

| Configuration               | Expect                         | Meaning                                                               |
| --------------------------- | ------------------------------ | --------------------------------------------------------------------- |
| `target`                    | pass                           | `GuardBoundary`: no step boundary while a live block is open          |
| `today-StreamAccepted`      | violates `StreamAccepted`      | As-built: the SDK rejects the reasoning delta after the boundary      |
| `today-FoldedToolConcluded` | violates `FoldedToolConcluded` | As-built: later results are folded but their calls never conclude     |
| `today-OneLiveWakePerFrame` | violates `OneLiveWakePerFrame` | Without `FrameClock`: every live event wakes the projection's readers |

The frame clock (`FrameClock`, chat performance WP-06): readers see `vis`, the folded state as of the last publish. A live-only change publishes from the next animation frame; a durable row publishes at once with any live change still waiting. `target` checks `OneLiveWakePerFrame`, `DurableAtOnce`, `FrameAtomic` and the liveness `LivePublished` under weak fairness of `Frame`.

## Correspondence to implementation

| Model                               | Runtime seam                                                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `FoldOutput`                        | `foldLiveRow` → `projectAgentHostEvent` `tool-output` in `apps/libs/chat-ui/src/services/agent-host-event-projection.ts` |
| `Boundary`, `GuardBoundary`         | `hasOpenStreamBlock`: an open text or reasoning block holds back the result's step boundary                              |
| `LiveStart`, `LiveDelta`, `LiveEnd` | `reduceChatProjection` `live` → `projectAgentHostLiveEvent` `thinking-*`                                                 |
| `active`, `errored`, `shown`        | `selectTranscript` → `reduceChunks`, the synchronous fold of the projection (T4)                                         |
| `Frame`, `vis`, `pending`, `wakes`  | `ChatSessionStore` `#projectionOf`: live-only snapshots publish from one frame callback per chat                         |

The `paused` lifecycle row already keeps the same rule through `hasOpenBlock`. The regression tests are in `app/machines/chat-projection.logic.test.ts` under "durable tool results read after the next step went live".

## Live resume

`LiveResume.tla` checks that a live subscription is lossless from its first event (chat reconnect charter D5 to D7, invariants I5 to I7). One run's open step of text or reasoning blocks streams through the host's fan-out; one page subscriber attaches, detaches and reattaches at any step, either on the writer's own worker or through a worker that only relays the holder's frames. The properties are the page's: `ShownIsPrefix` (what it shows of a block is a prefix of what the host produced, nothing applied twice) and `Converges` (with a subscriber attached, one live generation and no overflow, the page's text reaches the host's once the host is idle; its quiescence predicate is `Quiescent`). `TailBounded`, `TailOnlyAtWriter`, `NoResyncLoop` and `NoGivingUpWithATail` guard the rules the reviews added. The host's half, the tail and the relay's tail sync, is an assumption the model states; `packages/agent-host/src/launchers/live-resume.assumptions.test.ts` checks it on the launcher.

Rule knobs, `TRUE` in the target: `KeepTail` (the spec plan's `Tail`, renamed because `Sequences` defines `Tail`), `Anchored`, `Sync`, `FlushFirst`, `BlockRetire`, `DropOnHandover` and `StartOnly`. As built at `0d27459b5` is `KeepTail = FALSE` and `Anchored = FALSE`. `Relay`, `AllowHandover`, `TailCap` and `Labelled` set the environment. Every configuration pins every constant.

| Configuration                            | Expect                         | Meaning                                                                                          |
| ---------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------ |
| `LiveResume.target`                      | pass                           | Every rule on, a relaying worker, holders that appear, change, leave or are replaced, no fence   |
| `LiveResume.target-direct`               | pass                           | Every rule on, the writer's own worker, two blocks, one live generation                          |
| `LiveResume.today-Converges`             | violates `Converges`           | As built: the parked step's text never reaches a late subscriber (#2297); fixed by W2            |
| `LiveResume.today-ShownIsPrefix`         | violates `ShownIsPrefix`       | As built: a late subscriber's first delta lands as the block's beginning; fixed by W4            |
| `LiveResume.tail-only-ShownIsPrefix`     | violates `ShownIsPrefix`       | Witness: past the cap the tail alone leaves an unanchored delta                                  |
| `LiveResume.relay-Converges`             | violates `Converges`           | A relaying worker that does not ask the holder never has the beginning (run G1); fixed by W3     |
| `LiveResume.message-retire-Converges`    | violates `Converges`           | Witness: retiring by message loses a block that is still open                                    |
| `LiveResume.no-flush-ShownIsPrefix`      | violates `ShownIsPrefix`       | Witness: an `lt` that overtakes the holder's buffered deltas appends them again                  |
| `LiveResume.kept-tail-TailOnlyAtWriter`  | violates `TailOnlyAtWriter`    | Witness: a tail that outlives its writer                                                         |
| `LiveResume.refed-ShownIsPrefix`         | violates `ShownIsPrefix`       | Witness: a tail rebuilt from later deltas after a fence claims a suffix starts at 0              |
| `LiveResume.overflow`                    | pass                           | A dropped tail degrades to nothing more until the block ends, with one resubscription per block |
| `LiveResume.target-handover`             | pass                           | Every rule on, the writer's own worker, with fences and new generations: safety only            |
| `LiveResume.relay-fence-ShownIsPrefix`   | violates `ShownIsPrefix`       | Found by W1b in D7, returned to the charter owner (see below)                                    |
| `LiveResume.target-direct-wide`          | pass (nightly)                 | `target-direct`'s safety properties at three units of content, with fences                       |
| `LiveResume.export`                      | pass                           | The labelled graph export behind `LiveResume/graph.json` and `LiveResume/suite.json`             |

The `pr` configurations are sized for the 3-minute family budget (one block on a relaying worker, two on the writer's own; two units of content; two subscriptions; one change of generation). `LiveResume.target-direct-wide` checks the safety properties at the spec plan's content bound of three units in the `nightly` tier. Two blocks on a relaying worker outgrow TLC's 1 GB heap even for safety alone, and the relay's rules act per block, so the relay is checked with one.

What the model leaves out, and where it is covered: tool parts (a late subscriber gets a call's start, no input deltas and the whole input on its end, all idempotent: W2's and W4's rows); ACP deltas (they state their offsets and take the rule of a replayed delta); the page's fold of a checkpoint row (a checkpoint here decides only retirement); pauses (they retire and publish nothing); and the attachment's resubscription after an unknown-run hold or a staging overflows (the model's one run is known from the start: W4's rows). Conflation is not an action: it merges only offset-less deltas of one block, so a merged delta applies as its parts would. A holder's release and this worker's claim are ordered behind everything the old holder posted on the channel.

**Returned to the charter owner.** With every rule on, a fence on the holder breaks D7: a subscriber that joined a relaying worker before the holder was heard is registered at once and anchors a block from relayed frames; on the first heartbeat it asks the holder and discards frames until the `lt`; the fenced generation's tail holds nothing of that block, so the `lt` brings nothing for it, the block stays anchored, and its next delta is appended at the wrong position. A tail dropped at the cap leads to the same. `relay-fence-ShownIsPrefix` records it, and `target` has no fence until the charter rules on it. The same ask after a change of holder is safe, because the old holder's blocks get nothing more.

### Correspondence to implementation

| Model                                      | Runtime seam                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `Start`, `Produce`, `EndBlock`, `Publish`  | `onLiveEvent` → `createFanOut` `publish` in `packages/agent-host/src/launchers/agent-launcher.ts` |
| `tail`, `TailEvents`, retirement           | `packages/agent-host/src/launchers/live-tail.ts` (W2)                                            |
| `Subscribe`                                | `createFanOut` `subscribe`                                                                       |
| `Post`, `Answer`, `RelayFrame`, holders    | the relay module and `browser/leadership.ts` (W3)                                                |
| `Deliver` (`Apply`)                        | `live-anchor.ts` (W4) ahead of `projectAgentHostLiveEvent`                                       |
| `Resubscribe`, `Lost`                      | `apps/ui/app/chat-clients/_internal/host-attachment.ts`                                          |
| `FoldDurable`                              | the projection's fold of a block's final row                                                     |

`live-resume.conformance.test.ts` holds the manifest check (`LiveResume/drift.json`, its reviewed sources acknowledged under `LiveResume/reviews/`) and the committed traces.
