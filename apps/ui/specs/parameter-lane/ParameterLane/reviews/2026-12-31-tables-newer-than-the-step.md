`IsLate`, which is `selectCadIsTableLate`, also asks whether the table was asked for before the program's step was made
(`b <= preview.asked`). The machine keeps the builds that end after the step with it (`laterBuilds`): the pump sends no
sample while a build runs, so those are the builds asked for later. A new step begins without any, as `asked` is read anew.

`NewerTableIsNotLate` holds the rule and `newer-table-late` takes it out. `ProgramStepEnds` is new: after the drag, the step
ends whatever was held back for it.

```sha256
8ba2b6f8391ba66efbba6d38ec027707e61ed54991016503831c12dd76d2a374  apps/ui/app/machines/cad.machine.ts
6cc47d0ab9cd6c43f67afbf12db7702bcbe1420998ed878cbccadf319de21224  apps/ui/app/machines/parameter-lane.ts
```
