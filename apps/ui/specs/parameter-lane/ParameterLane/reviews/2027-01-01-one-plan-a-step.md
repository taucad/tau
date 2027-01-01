`isSampleAwaitingProgram` asks what is on its way to the panes before it asks the two questions that plan the sample, and
`awaitedByStep` does the same. Each step of a program was planned twice: by the pump's question, and where it is drawn.

No answer changes. The model has no such order: its pump may end a wait at any time, so every wait is covered, and
`unplannedPatch` still reads the same `awaitedByScrub`. That the order keeps the answer and plans no more often is proved in
`specs/lean/SampleWait.lean`.

```sha256
92c94dffb72b603482504622470f05ae2b42c1fd2609ce296e6d4ba3b733bed6  apps/ui/app/machines/cad.machine.ts
b0d102321a65dccb37bb971e898614f8a562a9d956e7d5e98687c6f1ecc1ba1a  apps/ui/app/machines/parameter-lane.ts
```
