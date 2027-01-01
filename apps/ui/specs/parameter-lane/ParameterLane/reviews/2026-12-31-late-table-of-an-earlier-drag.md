`PaneShows` asks `IsLate`, which is `selectCadIsTableLate`: a pane that draws a program's step does not get a sample's table
from before the unit's last answer. `use-table-lane.ts`, new among the reviewed sources, keeps the table under the step.
`ProgramNotOverrun` now speaks of every earlier drag too, so `drag.from` is gone.

`Refuse` drops a step that waits for a table on its way (of a cancel, or of a commit) before it asks who has the drag, as
`refusedPreview` does now. `RefusedStepEnds` holds it. `EstimatesAskNothing` and `EstimateOverAnAnswer` say more than before.

```sha256
2df89d7bc304e6b64822132703528a870828340ca8b2cc6ee3b08589a55e2ab4  apps/ui/app/machines/cad.machine.ts
6d80473d96ba6c4411a078edb7f4f050824837ef66555fe381e92741b7698dbd  apps/ui/app/routes/w.$workspace.$project/use-table-lane.ts
```
