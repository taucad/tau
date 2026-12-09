D21 round 6 on #3540 found that `SubBudget = 1` in every target withheld every tail of more than one unit, so no target with every rule on sent a multi-unit tail: the two-block tail with content in both (`target-direct`, `target-direct-wide`) and the two- or three-unit offset-0 delta (`target-handover`, `target-long`) went unchecked. It also found the `Converges` premise too broad: one withheld block voided the property for every block. This note replaces the round 5 note's sentence on the targets' budget and its reading of the premise; `live-tail.ts` is unchanged.

Each target now sets `SubBudget = TailCap - 1`, so a full tail is withheld and every shorter one is sent: `1` in `target`, `target-direct`, `target-wide` and `target-handover-wide`, `2` in `target-handover` and `target-long`, `3` in `target-direct-wide`. The new pr-tier `target-direct-fits` is `target-direct` with `SubBudget = 2`, the cap, so every tail is sent. TLC finds a multi-unit tail on the wire in `target-direct-fits`, `target-direct-wide`, `target-handover` and `target-long`, and a two-block tail with content in both in `target-direct-fits` and `target-direct-wide`; in `target-direct` it finds neither.

`Converges` is now per block, as `NoGivingUpWithATail` is: with a subscriber attached from some point on, one live generation and no overflow, the page settles in `Quiescent` with every block its subscription was sent (`~withheld[b]`) equal to what the host produced. A withheld block is read as without a tail, as built on `main`. Every target that checks it passes, and every recorded verdict is unchanged.

The relaying worker's `Answer` (`lt`) is not budgeted; that is right for W2, where no relay answers an `ls`. W3, when it builds the `lt` reply from `snapshot`, must apply `SubBudget` and mark `withheld` in `Answer`.

```sha256
9253262eb178df279316bef322a2138707db19e803ec22c921754d605bfcf9cc  packages/agent-host/src/launchers/live-tail.ts
```
