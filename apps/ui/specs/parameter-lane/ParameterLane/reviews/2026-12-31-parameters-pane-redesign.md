The parameters pane redesign changes the pump in three places, and the model holds as it is.

- A lane that goes while its drag is live (the pane turned to another model) now sends `restoreParameters` when the drag
  has sent a sample, and nothing when it has not. That is `Cancel`, whose `drag.sent` is the same condition. Before, the
  drag ended with neither a `Commit` nor a `Cancel`, which the model has no step for.
- Drags are counted per unit and no longer per lane. The count only tells a release whose write is still pending that a
  newer drag has begun, and then its late restore is not sent, as before within one lane. The model's drags follow one
  another on the unit, so a second lane's drag is the next `Start`.
- `followsScrub` asks whether a sample would need no kernel run. It reads the unit and sends nothing.

What `Scrub`, `EstimateAhead`, `Commit` and `ReleaseUnchanged` send is unchanged. The rest of the change to the file is
the pane's source, not the pump.

```sha256
4ba6849c1687daa58e051ee538f828d2fcd2fff19ac1b2f88b7494788694f94d  apps/ui/app/routes/w.$workspace.$project/chat-parameters.tsx
```
