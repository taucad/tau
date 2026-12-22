---
runtime: minor
runtime-testing: patch
grbl: patch
bambu: patch
carvera: patch
---

`@taucad/runtime` names its machine, host and runtime protocol ids by their id kinds. Each kind is a string to read; a value gets its kind by parsing with the schema of the same name, and no id changes on the wire or on disk.

**Machines** (`@taucad/runtime/machine`): `MachineId`, `MachinePhysicalId`, `MachineCandidateId`, `MachineCeremonyId`, `MachineOperationId`, `MachineJobId`, `MachinePreparationId`, `MachineRunId`, `MachineTransferId` and `MachineActivityId`, each with its schema, and `generateMachineOperationId` and `generateMachineJobId` for a caller that needs a fresh one. They hold what the machines channel and store always held, 1 to 256 characters, so every stored binding, job and operation reads as before. `@taucad/runtime/machine/ids` exports the same kinds alone, for code that names a machine without the machines client.

**Machine settings** (`@taucad/runtime/machine/settings`): `MachineProfileId` was a plain string and is now a kind, with `machineProfileIdSchema`: 1 to 64 lower-case letters and digits, in words joined by `-`, which is what the settings file has always taken. Parse a profile id before you pass it as `profileId` or key a record's `profiles` by it.

**Hosts** (`@taucad/runtime/host`): `HostInstanceId`, `HostAuthorityId`, `HostWorkspaceId` and `HostActorId`; the jobs contract adds `HostJobId`, `HostJobAttemptId` and `HostJobCommandId`.

**Runtime protocol** (`@taucad/runtime/types`): `RuntimeDocumentId`, `RuntimeEvaluationId`, `RuntimeSubscriptionId`, `RuntimeRequestId`, `RuntimeOperationId` and `RuntimeSessionId`. A token on the runtime wire is now at most 1024 characters.

**Electron and preparation**: `ElectronRuntimeHostId` and `ElectronRuntimeRequestId` (`@taucad/runtime/electron/renderer`), and `PreparationAttemptId` (`@taucad/runtime/preparation/node`).

**Renamed**: `machineTypeIdSchema` (`@taucad/runtime/machine/settings`) is `machineTypeSchema`. A machine type is a name a package's author chooses, not an id kind, so its type `MachineTypeId` is now `MachineType`; what it accepts is unchanged.

Code that writes one of these ids as a plain string parses it first:

```ts
import { machineIdSchema, machineOperationIdSchema } from '@taucad/runtime/machine';

await machines.stop({
  machineId: machineIdSchema.parse('workshop-printer'),
  operationId: machineOperationIdSchema.parse('stop-1'),
});
```

A machine provider parses the ids its machine reports: `physicalId` with `machinePhysicalIdSchema` and a run's id with `machineRunIdSchema`.
